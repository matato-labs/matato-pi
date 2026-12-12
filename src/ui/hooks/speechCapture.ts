import { responseError } from '../apiRequest.ts';

export async function transcribeAudio(audio: Blob, signal: AbortSignal) {
  const response = await fetch('/api/ui/speech/transcriptions', {
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'error',
    headers: { Accept: 'application/json', 'Content-Type': audio.type },
    body: audio,
    signal,
  });
  if (!response.ok) throw responseError(await response.text(), response.status);
  const result = (await response.json()) as { text?: string };
  return typeof result?.text === 'string' ? result.text.trim() : '';
}
