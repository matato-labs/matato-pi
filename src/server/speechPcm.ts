import { maxSpeechPcmBytes, speechPcmType } from '../shared/speech.ts';
import { contentType } from './requestBody.ts';

const invalidAudio = () => new Error('Invalid streamed speech audio.');

/** Pass through raw mono PCM with backpressure, a byte limit and no provider headers. */
export async function pcmResponse(response: Response, signal: AbortSignal) {
  const type = contentType(response);
  if (response.status !== 200 || !response.body || ![speechPcmType, 'audio/pcm'].includes(type)) {
    await response.body?.cancel();
    throw invalidAudio();
  }

  const reader = response.body.getReader();
  let bytes = 0;
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', abort);
    void reader.cancel().catch(() => {});
  };
  const abort = () => close();
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (signal.aborted) throw invalidAudio();
          bytes += value?.byteLength ?? 0;
          if (bytes > maxSpeechPcmBytes || (done && (!bytes || bytes % 2))) throw invalidAudio();
          if (done) {
            close();
            controller.close();
          } else controller.enqueue(value);
        } catch {
          close();
          controller.error(invalidAudio());
        }
      },
      cancel: close,
    },
    { highWaterMark: 0 },
  );

  if (signal.aborted) close();
  else signal.addEventListener('abort', abort, { once: true });
  return new Response(body, { headers: { 'Content-Type': speechPcmType } });
}
