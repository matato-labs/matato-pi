import type { MiddlewareHandler } from 'hono';

import type { SpeechService } from '../../domain/speech/index.ts';
import { maxPlaybackCharacters, maxRecordingBytes } from '../../shared/speech.ts';
import type { HttpApp, HttpContext, ServerEnv } from '../httpLifecycle.ts';
import { readBytes } from '../requestBody.ts';
import { httpOnly } from '../webSocketTransport.ts';
import { ApiError } from './errors.ts';
import { guard, noStore, validate } from './input.ts';
import { object } from './schema.ts';

const audioTypes = new Set(['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/wav', 'audio/mpeg']);

function mediaType(value: string | undefined | null) {
  return value?.split(';', 1)[0].trim().toLowerCase() ?? '';
}

function speechAdmission(): MiddlewareHandler<ServerEnv> {
  let active = 0;
  return async (c, next) => {
    if (new URL(c.req.url).search) throw new ApiError(422, 'Speech does not accept query options.');
    if (active >= 4) throw new ApiError(429, 'Too many active speech requests.');
    if (c.env.outgoing.destroyed) throw new ApiError(408, 'Speech request cancelled.');
    active++;
    // Include a slow audio download, not only the time until its response headers are ready.
    c.env.outgoing.once('close', () => active--);
    await next();
  };
}

async function readRecording(c: HttpContext) {
  const type = mediaType(c.req.header('content-type'));
  if (!audioTypes.has(type)) throw new ApiError(415, 'Unsupported recording format.');
  const bytes = await readBytes(c, maxRecordingBytes);
  if (!bytes.length) throw new ApiError(422, 'The recording is empty.');
  if (c.var.isClosing()) throw new ApiError(503, 'Application is closing');
  return new Blob([bytes], { type });
}

/** Expose only recording transcription and text playback through the protected UI API. */
export function registerSpeech(app: HttpApp, speech: SpeechService) {
  const admit = speechAdmission();
  const playback = object(
    { text: { type: 'string', pattern: '\\S', maxLength: maxPlaybackCharacters } },
    ['text'],
  );

  app.post('/api/ui/speech/transcriptions', httpOnly, noStore, admit, async (c) => {
    const audio = await readRecording(c);
    const text = await speech.transcribe(audio, c.req.raw.signal);
    return c.json({ text });
  });

  app.post(
    '/api/ui/speech/playback',
    httpOnly,
    noStore,
    admit,
    guard((c) => {
      if (mediaType(c.req.header('content-type')) !== 'application/json')
        throw new ApiError(415, 'Playback requires application/json.');
    }),
    validate<{ text: string }>({ body: playback }, { limit: 64 * 1024 }),
    async (c) => {
      const audio = await speech.speak(c.req.valid('json').text, c.req.raw.signal);
      const type = mediaType(audio.headers.get('content-type'));
      if (!audio.ok || !audio.body || !audioTypes.has(type)) {
        await audio.body?.cancel();
        throw new ApiError(502, 'Speech provider returned invalid audio.');
      }
      // Do not forward provider headers, cookies, or error bodies.
      return c.newResponse(audio.body, { headers: { 'Content-Type': type } });
    },
  );
}
