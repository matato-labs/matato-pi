import type { SpeechService } from '../../domain/speech/index.ts';
import { maxPlaybackBytes, maxRecordingBytes, speechPcmType } from '../../shared/speech.ts';
import type { HttpApp } from '../httpLifecycle.ts';
import { contentType, readBytes } from '../requestBody.ts';
import { httpOnly } from '../webSocketTransport.ts';
import { ApiError } from './errors.ts';
import { guard, noStore, validate } from './input.ts';
import { object } from './schema.ts';

const extensions = new Map([
  ['audio/webm', 'webm'],
  ['audio/mp4', 'mp4'],
  ['audio/ogg', 'ogg'],
  ['audio/wav', 'wav'],
  ['audio/mpeg', 'mp3'],
]);

/** Expose only recording transcription and text playback through the protected UI API. */
export function registerSpeech(app: HttpApp, speech: SpeechService) {
  let active = 0;
  const admit = guard((c) => {
    if (new URL(c.req.url).search) throw new ApiError(422, 'Speech does not accept query options.');
    if (active >= 4) throw new ApiError(429, 'Too many active speech requests.');
    if (c.env.outgoing.destroyed) throw new ApiError(408, 'Speech request cancelled.');
    active++;
    // Include a slow audio download, not only the time until its response headers are ready.
    c.env.outgoing.once('close', () => active--);
  });

  app.post('/api/ui/speech/transcriptions', httpOnly, noStore, admit, async (c) => {
    const request = c.req.raw;
    const type = contentType(request);
    const extension = extensions.get(type);
    if (!extension) throw new ApiError(415, 'Unsupported recording format.');
    const bytes = await readBytes(request, maxRecordingBytes);
    if (!bytes.length) throw new ApiError(422, 'The recording is empty.');
    if (c.var.isClosing()) throw new ApiError(503, 'Application is closing');
    const file = new File([bytes], `recording.${extension}`, { type });
    return c.json({ text: await speech.transcribe(file, request.signal) });
  });

  const playback = object(
    { text: { type: 'string', pattern: '\\S', maxLength: maxPlaybackBytes } },
    ['text'],
  );
  for (const [path, format, type] of [
    ['playback', 'wav', 'audio/wav'],
    ['live-playback', 'pcm', speechPcmType],
  ] as const)
    app.post(
      `/api/ui/speech/${path}`,
      httpOnly,
      noStore,
      admit,
      guard((c) => {
        if (contentType(c.req.raw) !== 'application/json')
          throw new ApiError(415, 'Playback requires application/json.');
      }),
      validate<{ text: string }>({ body: playback }, { limit: 64 * 1024 }),
      async (c) => {
        const { text } = c.req.valid('json');
        if (Buffer.byteLength(text) > maxPlaybackBytes)
          throw new ApiError(422, 'Playback text is too long.');

        const audio = await speech.speak(text, c.req.raw.signal, format);
        return c.newResponse(audio, {
          headers: { 'Content-Type': type, ...(format === 'pcm' && { 'X-Accel-Buffering': 'no' }) },
        });
      },
    );
}
