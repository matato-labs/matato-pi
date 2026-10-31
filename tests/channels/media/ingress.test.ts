import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { attachment, fixture, response } from './fixtures.ts';

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);

async function prepared(data: Buffer | string) {
  const state = fixture(async () => response(data));

  expect(state.worker.prepare(1)).toEqual({ ok: true });

  await state.worker.flush();

  return state;
}

describe('persisted inbound media', () => {
  it.each([
    [png, 'image/png'],
    [Buffer.from([255, 216, 255, 0]), 'image/jpeg'],
    [Buffer.from('RIFF0000WEBPfixture'), 'image/webp'],
  ])('classifies bytes into exact Pi inline fields (%s)', async (bytes, mime) => {
    const state = await prepared(bytes);

    expect(state.event()).toMatchObject({
      state: 'pending',
      mediaArtifacts: {},
      preparedInput: {
        message: 'caption',
        images: [{ type: 'image', data: bytes.toString('base64'), mimeType: mime }],
      },
    });
    expect(readdirSync(state.root)).toEqual([]);
  });

  it.each(['GIF89a-animation', '%PDF-document', 'text file'])(
    'retains generic/GIF documents with opaque absolute paths (%s)',
    async (data) => {
      const state = await prepared(data);
      const [id] = Object.keys(state.event().mediaArtifacts);

      expect(id).toMatch(/^[A-Za-z0-9_-]{32}$/);
      expect(state.event().mediaArtifacts).toEqual({ [id!]: true });

      const mime = data.startsWith('GIF8') ? 'image/gif' : 'application/octet-stream';

      expect(state.event().preparedInput).toEqual({
        message: `caption\n[Private attachment path: ${JSON.stringify(join(state.root, id!))}; ${mime}; ${Buffer.byteLength(data)} bytes]`,
      });
      expect(readFileSync(join(state.root, id!), 'utf8')).toBe(data);
    },
  );

  it('stores an image above 5MB rather than inline', async () => {
    const state = await prepared(Buffer.concat([png, Buffer.alloc(5_000_000)]));

    expect(state.event().preparedInput?.images).toBeUndefined();
    expect(state.event().preparedInput?.message).toContain('image/png; 5000009 bytes');
  });

  it('uses the original source channel for a routed thread and ignores forged filename/MIME', async () => {
    const state = fixture(async () => response('generic'));

    state.attach([attachment({ filename: '../../evil.png', content_type: 'image/png' })]);

    const event = state.event();

    event.payload.source_channel_key = '9';
    event.payload.channel_key = 'parent';
    state.repository.events.set(1, event);
    state.worker.prepare(1);
    await state.worker.flush();

    expect(state.event().preparedInput?.message).toContain('application/octet-stream');
    expect(state.event().preparedInput?.images).toBeUndefined();
  });
});

describe('media ingress policy', () => {
  it.each([
    { message_id: 'foreign' },
    { channel_id: 'foreign' },
    { provider: 'telegram' },
    { url: 'http://cdn.discordapp.com/attachments/9/50/file' },
    { url: 'https://cdn.discordapp.com.evil/attachments/9/50/file' },
    { url: 'https://cdn.discordapp.com@127.0.0.1/attachments/9/50/file' },
    { url: 'https://cdn.discordapp.com:444/attachments/9/50/file' },
    { url: 'https://cdn.discordapp.com/attachments/99/50/file' },
    { url: 'https://cdn.discordapp.com/attachments/9/50/%2e%2e' },
    { url: 'https://cdn.discordapp.com/attachments/9/50/%2fetc' },
    { url: 'file:///etc/passwd' },
  ])('rejects foreign identities/URLs before transport: %j', async (changes) => {
    const download = vi.fn(async () => response(png));
    const state = fixture(download);

    state.attach([attachment(changes)]);
    state.worker.prepare(1);
    await state.worker.flush();

    expect(download).not.toHaveBeenCalled();
    expect(state.event()).toMatchObject({
      state: 'media_failed',
      preparedInput: null,
      mediaArtifacts: {},
    });
  });

  it('rejects more than four attachments without a download', async () => {
    const download = vi.fn(async () => response(png));
    const state = fixture(download);

    state.attach(Array.from({ length: 5 }, () => attachment()));
    state.worker.prepare(1);
    await state.worker.flush();

    expect(download).not.toHaveBeenCalled();
    expect(state.event().state).toBe('media_failed');
  });

  it('enforces combined bytes and cleans an earlier document', async () => {
    const state = fixture(async () => response(Buffer.alloc(5_000_001)));

    state.attach([
      attachment(),
      attachment({ id: '51', url: 'https://cdn.discordapp.com/attachments/9/51/file' }),
    ]);
    state.worker.prepare(1);
    await state.worker.flush();

    expect(state.event()).toMatchObject({
      state: 'media_failed',
      preparedInput: null,
      mediaArtifacts: {},
    });
    expect(readdirSync(state.root)).toEqual([]);
  });

  it.each([302, 413, 500])('rejects HTTP status %s and closes the response', async (status) => {
    const close = vi.fn();
    const state = fixture(async () => ({ ...response('private', status), close }));

    state.worker.prepare(1);
    await state.worker.flush();

    expect(state.event().state).toBe('media_failed');
    expect(close).toHaveBeenCalledOnce();
  });

  it('rejects compressed and oversized responses before reading bodies', async () => {
    const body = {
      [Symbol.asyncIterator]: vi.fn(async function* () {
        yield png;
      }),
    };
    const state = fixture(async () => ({ status: 200, contentEncoding: 'gzip', body, close() {} }));

    state.worker.prepare(1);
    await state.worker.flush();

    expect(body[Symbol.asyncIterator]).not.toHaveBeenCalled();
    expect(state.event().state).toBe('media_failed');
  });

  it('leaves text input untouched without creating files', async () => {
    const download = vi.fn();
    const state = fixture(download);

    state.attach([]);
    state.worker.prepare(1);
    await state.worker.flush();

    expect(state.event().preparedInput).toEqual({ message: 'caption' });
    expect(download).not.toHaveBeenCalled();
  });
});

describe('Telegram provider identity', () => {
  function telegramFixture() {
    const download = vi.fn(async () => response('%PDF-private'));
    const state = fixture(download);

    state.telegram();
    state.attach([{ file_id: 'opaqueDoc', channel_id: '9', message_id: '100', kind: 'document' }]);

    return { ...state, download };
  }

  it('resolves a server file path without persisting token/URL fields', async () => {
    const state = telegramFixture();
    const getFile = vi.spyOn(state.transport, 'getTelegramFile');

    state.worker.prepare(1);
    await state.worker.flush();

    expect(getFile).toHaveBeenCalledWith(1, 'opaqueDoc', expect.any(AbortSignal), 1);
    expect(state.download).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'telegram',
        connectionId: 1,
        filePath: 'docs/server.pdf',
        redirect: 'error',
        retry: false,
        decompress: false,
      }),
    );
    expect(state.event().preparedInput?.message).toContain('Private attachment path:');
    expect(JSON.stringify(state.event())).not.toContain('api.telegram.org');
  });

  it.each([
    { file_id: 'foreign', file_path: 'docs/server.pdf' },
    { file_id: 'opaqueDoc', file_path: '../../etc/passwd' },
    { file_id: 'opaqueDoc', file_path: 'docs/%2e%2e/file' },
    { file_id: 'opaqueDoc', file_path: 'docs/server.pdf', file_size: 10_000_001 },
    { file_id: 'opaqueDoc', file_path: 'docs/server.pdf', file_size: -1 },
  ])('rejects unsafe getFile response %j', async (file) => {
    const state = telegramFixture();

    state.transport.getTelegramFile = async () => file;
    state.worker.prepare(1);
    await state.worker.flush();

    expect(state.download).not.toHaveBeenCalled();
    expect(state.event().state).toBe('media_failed');
  });
});
