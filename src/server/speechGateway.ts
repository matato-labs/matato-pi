import {
  SpeechProviderFailure,
  type SpeechGateway,
  type SpeechRoute,
} from '../domain/speech/index.ts';

export type { SpeechRoute } from '../domain/speech/index.ts';

type Operation = 'transcriptions' | 'speech';
type ProviderFetch = (url: string, init: RequestInit) => Promise<Response>;
type Portkey = { routeSpeechRequest(request: Request, send: ProviderFetch): Promise<Response> };

const bases = { groq: 'https://api.groq.com/openai/v1', openai: 'https://api.openai.com/v1' };
const extensions = new Map([
  ['audio/webm', 'webm'],
  ['audio/mp4', 'mp4'],
  ['audio/ogg', 'ogg'],
  ['audio/wav', 'wav'],
  ['audio/mpeg', 'mp3'],
]);
const wavTypes = new Set(['audio/wav', 'audio/wave', 'audio/x-wav', 'application/octet-stream']);
const maxAudioBytes = 16 * 1024 * 1024;
const maxTranscriptBytes = 64 * 1024;

function invalidResponse() {
  return new Error('Invalid speech provider response.');
}

async function boundedBody(response: Response, limit: number) {
  const reader = response.body?.getReader();
  if (!reader) throw invalidResponse();

  const chunks: Array<Uint8Array> = [];
  let size = 0;
  try {
    if (Number(response.headers.get('content-length')) > limit) throw invalidResponse();
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) throw invalidResponse();
      chunks.push(chunk.value);
    }
    if (!size) throw invalidResponse();
    return Buffer.concat(chunks, size);
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}

function isWave(bytes: Buffer) {
  return (
    bytes.length > 44 &&
    bytes.toString('latin1', 0, 4) === 'RIFF' &&
    bytes.toString('latin1', 8, 12) === 'WAVE'
  );
}

// Portkey processes provider responses before returning them. Bound and sanitize
// the network response here, not after Portkey has parsed or cloned its body.
async function readProviderResponse(response: Response, playback: boolean) {
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? '';
  const expectedType = playback ? wavTypes.has(type) : type === 'application/json';
  if (response.status !== 200 || !expectedType) {
    await response.body?.cancel();
    throw invalidResponse();
  }

  const bytes = await boundedBody(response, playback ? maxAudioBytes : maxTranscriptBytes);
  if (playback && !isWave(bytes)) throw invalidResponse();
  return new Response(bytes, {
    headers: { 'content-type': playback ? 'audio/wav' : 'application/json' },
  });
}

function providerFetch(
  route: SpeechRoute,
  operation: Operation,
  signal: AbortSignal,
  rejected: (status: number) => void,
): ProviderFetch {
  const endpoint = `${bases[route.provider]}/audio/${operation}`;
  return async (url, init) => {
    if (url !== endpoint || init.method !== 'POST') throw new Error('Invalid speech route.');
    signal.throwIfAborted();
    const response = await fetch(url, { ...init, signal, redirect: 'error' });
    if (!response.ok) rejected(response.status);
    return readProviderResponse(response, operation === 'speech');
  };
}

/** Dispatch to the bundled Portkey handlers in memory. No process or listener is started. */
export function createSpeechGateway(): SpeechGateway {
  const shutdown = new AbortController();

  async function send(
    route: SpeechRoute,
    operation: Operation,
    body: FormData | string,
    client: AbortSignal,
  ) {
    const signal = AbortSignal.any([client, shutdown.signal]);
    signal.throwIfAborted();
    // src/server and each packaged entry point (dist/server, desktop, cli) are two levels deep.
    const path = new URL('../../dist/speech/portkey.mjs', import.meta.url);
    const portkey: Portkey = await import(path.href);
    signal.throwIfAborted();
    const headers = new Headers({
      authorization: `Bearer ${route.key}`,
      'x-portkey-provider': route.provider,
    });
    if (typeof body === 'string') headers.set('content-type', 'application/json');
    const request = new Request(`https://gateway.invalid/v1/audio/${operation}`, {
      method: 'POST',
      headers,
      body,
      signal,
    });
    // Portkey wraps upstream errors. Retain the HTTP status, never its body or headers.
    let rejectedStatus: number | undefined;
    const response = await portkey.routeSpeechRequest(
      request,
      providerFetch(route, operation, signal, (status) => {
        rejectedStatus = status;
      }),
    );
    signal.throwIfAborted();
    if (rejectedStatus !== undefined && !response.ok)
      throw new SpeechProviderFailure(
        route.provider === 'openai' ? 'OpenAI' : 'Groq',
        rejectedStatus,
      );
    if (!response.ok) throw invalidResponse();
    return response;
  }

  return {
    async transcribe(route, file, signal) {
      const extension = extensions.get(file.type.split(';')[0].trim().toLowerCase());
      if (!extension) throw new Error('Unsupported recording format.');
      const form = new FormData();
      form.set('file', file, `recording.${extension}`);
      form.set('model', route.model);
      form.set('response_format', 'json');
      const response = await send(route, 'transcriptions', form, signal);
      const result = (await response.json()) as { text?: string } | null;
      if (typeof result?.text !== 'string') throw invalidResponse();
      return result.text;
    },
    async speak(route, text, signal) {
      const body = JSON.stringify({
        model: route.model,
        voice: route.voice,
        input: text,
        response_format: 'wav',
      });
      const response = await send(route, 'speech', body, signal);
      if (response.headers.get('content-type') !== 'audio/wav') throw invalidResponse();
      return new Response(response.body, { headers: { 'content-type': 'audio/wav' } });
    },
    close() {
      shutdown.abort();
    },
  };
}
