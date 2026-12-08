import { expect, onTestFinished, test, vi } from 'vitest';

import { createSpeechService, type SpeechGateway } from '../../../src/domain/speech/index.ts';
import { registerErrors } from '../../../src/server/api/errors.ts';
import { registerSpeech } from '../../../src/server/api/speech.ts';
import { createHttpServer } from '../../../src/server/httpLifecycle.ts';
import { protectLocalServer } from '../../../src/server/security.ts';
import { createChannelBed } from '../../support/channels/fixtures.ts';
import { expectDatabaseRedacted } from '../../support/security/storage.ts';

async function startSpeech(
  gateway: Partial<SpeechGateway> = {},
  keys: Record<string, string> = { OPENAI_API_KEY: 'test-openai' },
) {
  const reads: Array<string> = [];
  const diagnostics: Array<string> = [];
  const unexpected = async () => {
    throw new Error('Unexpected gateway request');
  };
  const speech = createSpeechService({
    fetchSecret(name) {
      reads.push(name);
      if (!keys[name]) throw new Error('private credential store details');
      return keys[name];
    },
    gateway: { transcribe: unexpected, speak: unexpected, close() {}, ...gateway },
  });
  const server = createHttpServer();
  protectLocalServer(server.app);
  registerErrors(server.app, (error) => diagnostics.push(error.message));
  registerSpeech(server.app, speech);
  onTestFinished(async () => {
    speech.close();
    await server.close();
  });
  const url = `${await server.listen(0)}/api/ui/speech`;
  return {
    url,
    reads,
    diagnostics,
    speech,
    playback(text: string, signal?: AbortSignal) {
      return fetch(`${url}/playback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
        signal,
      });
    },
  };
}

test('transcribes raw recorder bytes and returns only audio for the selected text', async () => {
  const bed = await startSpeech({
    async transcribe(_key, file) {
      return file.type === 'audio/webm' && (await file.bytes()).join() === '0,128,255'
        ? 'A draft.'
        : '';
    },
    async speak(_key, text) {
      return new Response(text, {
        headers: { 'Content-Type': 'audio/mpeg', 'X-Provider-Secret': 'hidden' },
      });
    },
  });

  const transcript = await fetch(`${bed.url}/transcriptions`, {
    method: 'POST',
    body: new Blob([Uint8Array.of(0, 128, 255)], { type: 'audio/webm;codecs=opus' }),
  });
  expect(transcript.status).toBe(200);
  expect(transcript.headers.get('cache-control')).toBe('no-store');
  expect(await transcript.json()).toEqual({ text: 'A draft.' });

  const audio = await bed.playback('One selected reply.');
  expect(audio.status).toBe(200);
  expect(audio.headers.get('content-type')).toBe('audio/mpeg');
  expect(audio.headers.get('cache-control')).toBe('no-store');
  expect(audio.headers.has('x-provider-secret')).toBe(false);
  expect(await audio.text()).toBe('One selected reply.');
  expect(bed.reads).toEqual(['OPENAI_API_KEY', 'OPENAI_API_KEY']);
});

test('rejects disallowed speech input before reading credentials, including oversized chunked recordings', async () => {
  const bed = await startSpeech({ transcribe: async (_key, file) => `${file.size} bytes` });
  const max = 10 * 1024 * 1024;
  const postRecording = (bytes: BlobPart, type: string, origin?: string) => {
    const request = {
      method: 'POST',
      duplex: 'half',
      body: new Blob([bytes]).stream(),
      headers: { 'Content-Type': type, ...(origin && { Origin: origin }) },
    };
    return fetch(`${bed.url}/transcriptions`, request);
  };

  expect((await postRecording('audio', 'audio/webm', 'https://other.invalid')).status).toBe(403);
  expect((await postRecording('audio', 'application/octet-stream')).status).toBe(415);
  expect((await postRecording('', 'audio/webm')).status).toBe(422);
  expect((await postRecording(new Uint8Array(max + 1), 'audio/webm')).status).toBe(413);
  expect((await bed.playback(' \n ')).status).toBe(422);
  expect((await bed.playback('a'.repeat(4097))).status).toBe(422);
  const override = await fetch(`${bed.url}/playback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'Speak', provider: 'openai' }),
  });
  expect(override.status).toBe(422);
  expect(bed.reads).toEqual([]);

  const largest = await postRecording(new Uint8Array(max), 'audio/webm');
  expect(largest.status).toBe(200);
  expect(await largest.json()).toEqual({ text: '10485760 bytes' });
});

test('reads the current OpenAI token for each request and hides credential and provider failures', async () => {
  const keys: Record<string, string> = {};
  const tokens: Array<string> = [];
  const bed = await startSpeech(
    {
      async transcribe(key) {
        tokens.push(key);
        return 'Transcribed.';
      },
      async speak(key, text) {
        tokens.push(key);
        throw new Error(`provider ${key}: ${text}`);
      },
    },
    keys,
  );

  const missing = await bed.playback('private reply');
  expect(missing.status).toBe(503);
  expect(await missing.json()).toEqual({
    error: expect.stringMatching(/OPENAI_API_KEY.*credential store/),
  });
  expect(tokens).toEqual([]);

  keys.OPENAI_API_KEY = 'test-secret';
  const failure = await bed.playback('private reply');
  expect(failure.status).toBe(502);
  expect(await failure.json()).toEqual({
    error: expect.stringMatching(/^Speech provider unavailable/),
  });
  keys.OPENAI_API_KEY = 'dictation-secret';
  const transcript = await fetch(`${bed.url}/transcriptions`, {
    method: 'POST',
    body: new Blob(['recording'], { type: 'audio/webm' }),
  });
  expect(await transcript.json()).toEqual({ text: 'Transcribed.' });
  expect(tokens).toEqual(['test-secret', 'dictation-secret']);
  expect(bed.diagnostics).toEqual([]);
});

test('both speech operations use the saved OpenAI token without provider setup', async () => {
  const bed = await createChannelBed({
    environment: { OPENAI_API_KEY: 'environment-decoy' },
  });
  onTestFinished(bed.close);
  const playback = () =>
    bed.request('/api/ui/speech/playback', { method: 'POST', json: { text: 'Hello.' } });
  const transcribe = () =>
    bed.request('/api/ui/speech/transcriptions', {
      method: 'POST',
      body: new Blob(['recording'], { type: 'audio/webm' }),
    });
  for (const request of [playback, transcribe]) {
    const missing = await request();
    expect(missing.status).toBe(503);
    expect(await missing.json()).toEqual({ error: expect.stringContaining('OPENAI_API_KEY') });
  }

  const token = 'prior-openai-token';
  const saved = await bed.request('/api/ui/secrets/OPENAI_API_KEY', {
    method: 'PUT',
    json: { value: token },
  });
  expect(saved.status).toBe(204);
  await bed.restart();

  // Both operations now reach the gateway. The fixture blocks the external provider.
  expect((await playback()).status).toBe(502);
  expect((await transcribe()).status).toBe(502);
  expectDatabaseRedacted(bed, [token], expect);
  expect(bed.cli.stdout + bed.cli.stderr).not.toContain(token);
});

test('bounds simultaneous speech requests across both operations and cancels admitted work on shutdown', async () => {
  const signals: Array<AbortSignal> = [];
  const bed = await startSpeech({
    async speak(_key, _text, signal) {
      signals.push(signal);
      return new Promise<Response>(() => {});
    },
  });
  const admitted = Array.from({ length: 4 }, () => bed.playback('A reply'));
  await expect.poll(() => signals.length).toBe(4);

  const excess = await fetch(`${bed.url}/transcriptions`, {
    method: 'POST',
    body: new Blob(['recording'], { type: 'audio/webm' }),
  });
  expect(excess.status).toBe(429);
  expect(bed.reads).toHaveLength(4);

  bed.speech.close();
  expect((await Promise.all(admitted)).map((response) => response.status)).toEqual([
    408, 408, 408, 408,
  ]);
  expect(signals.every((signal) => signal.aborted)).toBe(true);
});

test('cancels the upstream operation on disconnect and releases a stalled request at the speech deadline', async () => {
  const signals: Array<AbortSignal> = [];
  const bed = await startSpeech({
    async speak(_key, _text, signal) {
      signals.push(signal);
      return new Promise<Response>(() => {});
    },
  });

  const client = new AbortController();
  const dropped = bed.playback('First reply', client.signal);
  await expect.poll(() => signals.length).toBe(1);
  client.abort();
  await expect(dropped).rejects.toThrow();
  await expect.poll(() => signals[0].aborted).toBe(true);

  const deadline = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const timer = vi
    .spyOn(AbortSignal, 'timeout')
    .mockImplementation((ms) => (ms === 60_000 ? deadline.signal : timeout(ms)));
  onTestFinished(() => timer.mockRestore());
  const waiting = bed.playback('Second reply');
  await expect.poll(() => signals.length).toBe(2);
  deadline.abort();
  const expired = await waiting;
  expect(expired.status).toBe(504);
  expect(await expired.json()).toEqual({ error: expect.stringMatching(/timed out/) });
  expect(signals[1].aborted).toBe(true);
  expect(bed.diagnostics).toEqual([]);
});
