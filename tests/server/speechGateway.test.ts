import { afterEach, expect, test, vi } from 'vitest';

import { createSpeechGateway } from '../../src/server/speechGateway.ts';

const groq = { provider: 'groq', model: 'whisper-large-v3-turbo', key: 'dictation-key' } as const;
const openai = { provider: 'openai', model: 'tts-1', key: 'playback-key', voice: 'alloy' } as const;
const wav = Buffer.from(
  '524946462600000057415645666d74201000000001000100803e0000007d00000200100064617461020000000000',
  'hex',
);

afterEach(() => vi.restoreAllMocks());

test('Portkey sends the recording and reply to their separately configured providers', async () => {
  const requests: Array<Request> = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    if (request.url.endsWith('/transcriptions')) return Response.json({ text: 'Editable draft' });
    return new Response(wav, {
      headers: { 'content-type': 'application/octet-stream', 'x-provider-detail': 'private' },
    });
  });
  const gateway = createSpeechGateway();
  const signal = new AbortController().signal;
  const recording = new Blob(['recording bytes'], { type: 'audio/webm;codecs=opus' });

  const text = await gateway.transcribe(groq, recording, signal);
  const audio = await gateway.speak(openai, 'One selected reply', signal);

  expect(text).toBe('Editable draft');
  expect(
    requests.map((request) => [
      request.url,
      request.headers.get('authorization'),
      request.redirect,
    ]),
  ).toEqual([
    ['https://api.groq.com/openai/v1/audio/transcriptions', 'Bearer dictation-key', 'error'],
    ['https://api.openai.com/v1/audio/speech', 'Bearer playback-key', 'error'],
  ]);
  const form = await requests[0].formData();
  expect(form.get('model')).toBe('whisper-large-v3-turbo');
  const file = form.get('file');
  expect(file).toBeInstanceOf(File);
  expect((file as File).name).toBe('recording.webm');
  expect(await (file as File).text()).toBe('recording bytes');
  expect(await requests[1].json()).toEqual({
    model: 'tts-1',
    voice: 'alloy',
    input: 'One selected reply',
    response_format: 'wav',
  });
  expect(Object.fromEntries(audio.headers)).toEqual({ 'content-type': 'audio/wav' });
  expect(Buffer.from(await audio.arrayBuffer())).toEqual(wav);
  gateway.close();
});

test('identifies a rejected provider token without exposing the upstream error body', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response('private provider details', { status: 401 }),
  );
  const gateway = createSpeechGateway();
  await expect(
    gateway.speak(openai, 'Private reply', new AbortController().signal),
  ).rejects.toThrow(/^OpenAI rejected the saved token\. Replace it in Settings → Voice\.$/);
  gateway.close();
});

test('rejects invalid audio and cancels oversized chunked responses before Portkey buffers them', async () => {
  const cancelled = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(16 * 1024 * 1024 + 1));
    },
    cancel: cancelled,
  });
  vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response('not audio', { headers: { 'content-type': 'audio/wav' } }))
    .mockResolvedValueOnce(new Response(body, { headers: { 'content-type': 'audio/wav' } }));
  const gateway = createSpeechGateway();
  const speak = () => gateway.speak(openai, 'Hello', new AbortController().signal);

  await expect(speak()).rejects.toThrow('Invalid speech provider response');
  await expect(speak()).rejects.toThrow('Invalid speech provider response');
  expect(cancelled).toHaveBeenCalled();
  gateway.close();
});

test('closing the gateway cancels a provider request and rejects new work', async () => {
  let started = () => {};
  const pending = new Promise<void>((resolve) => {
    started = resolve;
  });
  const network = vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
    const signal = init?.signal;
    if (!signal) throw new Error('Missing cancellation');
    started();
    return new Promise((_resolve, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
    );
  });
  const gateway = createSpeechGateway();
  const speak = () => gateway.speak(openai, 'Hello', new AbortController().signal);
  const result = speak();
  await pending;

  gateway.close();

  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  await expect(speak()).rejects.toMatchObject({ name: 'AbortError' });
  expect(network).toHaveBeenCalledTimes(1);
});
