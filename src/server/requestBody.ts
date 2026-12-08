import { parse } from 'secure-json-parse';

import type { JsonValue } from '../domain/sessions/index.ts';
import type { HttpContext } from './httpLifecycle.ts';

// Keep the transport error codes returned to clients outside the API error handler.
const failures = {
  FST_ERR_CTP_BODY_TOO_LARGE: [413, 'Request body is too large'],
  FST_ERR_CTP_INVALID_MEDIA_TYPE: [415, 'Unsupported Media Type'],
  FST_ERR_CTP_EMPTY_JSON_BODY: [
    400,
    "Body cannot be empty when content-type is set to 'application/json'",
  ],
  FST_ERR_CTP_INVALID_JSON_BODY: [
    400,
    "Body is not valid JSON but content-type is set to 'application/json'",
  ],
} as const;

export class BodyError extends Error {
  readonly statusCode: 400 | 413 | 415;

  constructor(readonly code: keyof typeof failures) {
    const [status, message] = failures[code];
    super(message);
    this.statusCode = status;
  }
}

export async function readBytes(message: Request | Response, limit: number) {
  if (Number(message.headers.get('content-length')) > limit)
    throw new BodyError('FST_ERR_CTP_BODY_TOO_LARGE');

  const chunks: Array<Uint8Array> = [];
  let size = 0;
  const reader = message.body?.getReader();
  try {
    while (reader) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) throw new BodyError('FST_ERR_CTP_BODY_TOO_LARGE');
      chunks.push(chunk.value);
    }
  } finally {
    reader?.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

function parseJson(text: string): JsonValue {
  if (!text) throw new BodyError('FST_ERR_CTP_EMPTY_JSON_BODY');
  try {
    return parse(text) as JsonValue;
  } catch {
    throw new BodyError('FST_ERR_CTP_INVALID_JSON_BODY');
  }
}

export function contentType(message: Request | Response) {
  return message.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() ?? '';
}

function mediaType(c: HttpContext) {
  const media = contentType(c.req.raw);
  if (media === 'application/json' || media === 'text/plain') return media;
  if (!media && !Number(c.req.header('content-length')) && !c.req.header('transfer-encoding'))
    return;
  throw new BodyError('FST_ERR_CTP_INVALID_MEDIA_TYPE');
}

export async function readBody(c: HttpContext, limit = 16_777_216): Promise<JsonValue | undefined> {
  if (['GET', 'HEAD', 'TRACE'].includes(c.req.method)) return;
  const media = mediaType(c);
  if (!media) return;
  const text = (await readBytes(c.req.raw, limit)).toString('utf8');
  return media === 'text/plain' ? text : parseJson(text);
}
