import { Hono } from 'hono';
import { createSpeechHandler } from '@portkey-ai/gateway/src/handlers/createSpeechHandler.ts';
import { createTranscriptionHandler } from '@portkey-ai/gateway/src/handlers/createTranscriptionHandler.ts';
import { hooks } from '@portkey-ai/gateway/src/middlewares/hooks/index.ts';
import { requestValidator } from '@portkey-ai/gateway/src/middlewares/requestValidator/index.ts';

import { transport } from './transport.mjs';

// The upstream CLI starts a public listener. Register only its two audio handlers,
// without its server, request logs, cache, proxy, or management console.
const router = new Hono();
router.use('*', hooks);
router.post('/v1/audio/transcriptions', requestValidator, createTranscriptionHandler);
router.post('/v1/audio/speech', requestValidator, createSpeechHandler);

export function routeSpeechRequest(request, send) {
  return transport.run(send, () => router.fetch(request));
}
