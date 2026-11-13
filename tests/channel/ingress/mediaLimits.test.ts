import {
  closeSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { connectIntegration, outgoingMessages } from '../../support/channels/fixtures.ts';
import { prompts, sendMedia, test } from '../../support/media/fixtures.ts';
import { mediaFiles, mediaState, transportAttempts } from '../../support/media/observations.ts';
import { png } from '../../support/media/transportServer.ts';

const byteLimits = ['declared', 'streamed'] as const;

test.concurrent.for(byteLimits)(
  '%s bytes above 10 MB fail without a Pi turn or stored artifact',
  { timeout: 15_000 },
  async (mode, { mediaBed: bed, expect }) => {
    // Hold oversized declared bodies open so truncation cannot masquerade as header-size rejection.
    const asset = bed.transport.asset(
      mode === 'declared'
        ? { declaredBytes: 10_000_001, hold: 'body' }
        : { chunked: true, data: Buffer.alloc(10_000_001, 65) },
    );

    await connectIntegration(bed, 'discord');

    await sendMedia(bed, 'discord', [asset]);

    await expect.poll(() => outgoingMessages(bed, 'discord'), { timeout: 5000 }).toHaveLength(1);
    expect(outgoingMessages(bed, 'discord')[0]?.body.content).toContain(
      'I could not process the attachment.',
    );
    expect(bed.transport.requests).toHaveLength(1);
    expect(bed.transport.requests[0]?.path).toBe(asset.path);
    expect(prompts(bed)).toEqual([]);
    expect(mediaState(bed).turns).toEqual([]);
    await expect
      .poll(() => mediaState(bed).events[0], { timeout: 5000 })
      .toMatchObject({
        state: 'failed',
        preparedInput: null,
        artifacts: {},
        turnId: null,
        error: 'Attachment processing failed; no agent turn was started.',
      });
    expect(mediaFiles(bed)).toEqual([]);
  },
);

test.concurrent('the 5 MB inline boundary keeps larger sniffed PNGs as private files', async ({
  mediaBed: bed,
  expect,
}) => {
  const inlineBytes = Buffer.alloc(5_000_000);
  const privateBytes = Buffer.alloc(5_000_001);

  png.copy(inlineBytes);
  png.copy(privateBytes);
  const inline = bed.transport.asset({ data: inlineBytes });
  const privateImage = bed.transport.asset({ data: privateBytes });

  bed.pi.configure({ turns: [{ text: 'Inline received.' }, { text: 'Private file received.' }] });
  await connectIntegration(bed, 'discord');

  await sendMedia(bed, 'discord', [inline]);

  await expect.poll(() => outgoingMessages(bed, 'discord'), { timeout: 5000 }).toHaveLength(1);
  expect(prompts(bed)[0]).toMatchObject({
    images: [{ type: 'image', mimeType: 'image/png', data: inlineBytes.toString('base64') }],
  });
  expect(mediaFiles(bed)).toEqual([]);
  expect(mediaState(bed).events[0]?.artifacts).toEqual({});

  await sendMedia(bed, 'discord', [privateImage], { id: 2 });

  await expect.poll(() => outgoingMessages(bed, 'discord'), { timeout: 5000 }).toHaveLength(2);
  expect(outgoingMessages(bed, 'discord')[1]?.body.content).toBe('Private file received.');
  expect(prompts(bed)).toHaveLength(2);
  expect(prompts(bed)[1]?.images).toBeUndefined();
  const files = mediaFiles(bed);
  const path = join(bed.mediaRoot, files[0]!);

  expect(files).toHaveLength(1);
  expect(readFileSync(path).equals(privateBytes)).toBe(true);
  expect(prompts(bed)[1]?.message).toContain(
    `[Private attachment path: ${JSON.stringify(path)}; image/png; 5000001 bytes]`,
  );
  expect(mediaState(bed).events[1]?.artifacts).toEqual({ [files[0]!]: true });
  expect(mediaState(bed).turns).toHaveLength(2);
}, 20_000);

const invalidResponses = ['redirect', 'compression'] as const;

test.concurrent.for(invalidResponses)(
  '%s responses are not followed or decoded and never reach Pi',
  { timeout: 15_000 },
  async (mode, { mediaBed: bed, expect }) => {
    const target = bed.transport.asset();
    const rejected = bed.transport.asset(
      mode === 'redirect'
        ? { status: 302, headers: { location: target.url } }
        : { data: gzipSync(png), headers: { 'content-encoding': 'gzip' } },
    );

    await connectIntegration(bed, 'discord');

    await sendMedia(bed, 'discord', [rejected]);

    await expect.poll(() => outgoingMessages(bed, 'discord'), { timeout: 5000 }).toHaveLength(1);
    expect(outgoingMessages(bed, 'discord')[0]?.body.content).toContain(
      'I could not process the attachment.',
    );
    await expect.poll(() => bed.transport.requests[0]?.closed, { timeout: 5000 }).toBe(true);
    expect(bed.transport.requests.map((request) => request.path)).toEqual([rejected.path]);
    await expect
      .poll(() => mediaState(bed).events[0], { timeout: 5000 })
      .toMatchObject({
        state: 'failed',
        preparedInput: null,
        artifacts: {},
        turnId: null,
      });
    expect(prompts(bed)).toEqual([]);
    expect(mediaState(bed).turns).toEqual([]);
    expect(mediaFiles(bed)).toEqual([]);
  },
);

const addresses = ['private', 'mixed', 'socket mismatch'] as const;

test.concurrent.for(addresses)(
  '%s addresses fail before unsafe media admission',
  { timeout: 15_000 },
  async (mode, { mediaBed: bed, expect }) => {
    bed.transport.setDns(mode === 'socket mismatch' ? 'public' : mode);
    const asset = bed.transport.asset({ socketMismatch: mode === 'socket mismatch' });

    await connectIntegration(bed, 'discord');

    await sendMedia(bed, 'discord', [asset]);

    await expect.poll(() => outgoingMessages(bed, 'discord'), { timeout: 5000 }).toHaveLength(1);
    expect(outgoingMessages(bed, 'discord')[0]?.body.content).toContain(
      'I could not process the attachment.',
    );
    expect(bed.transport.requests).toEqual([]);
    expect(transportAttempts(bed)).toHaveLength(mode === 'socket mismatch' ? 1 : 0);
    expect(prompts(bed)).toEqual([]);
    expect(mediaState(bed).turns).toEqual([]);
    await expect
      .poll(() => mediaState(bed).events[0], { timeout: 5000 })
      .toMatchObject({
        state: 'failed',
        preparedInput: null,
        artifacts: {},
        turnId: null,
      });
    expect(mediaFiles(bed)).toEqual([]);
  },
);

const quotas = ['storage count', 'storage bytes', 'attachment count'] as const;

test.concurrent.for(quotas)(
  '%s quota rejects media without changing existing storage',
  { timeout: 15_000 },
  async (quota, { mediaBed: bed, expect }) => {
    // Fixture setup at the external filesystem boundary uses the real, unchanged production limits.
    mkdirSync(bed.mediaRoot, { recursive: true, mode: 0o700 });
    if (quota === 'storage count') {
      for (let index = 0; index < 1000; index++)
        writeFileSync(join(bed.mediaRoot, `quota${index}`), '', { mode: 0o600 });
    }
    if (quota === 'storage bytes') {
      const file = openSync(join(bed.mediaRoot, 'quotaBytes'), 'wx', 0o600);

      try {
        ftruncateSync(file, 100_000_000);
      } finally {
        closeSync(file);
      }
    }
    const before = mediaFiles(bed);
    const assets = Array.from({ length: quota === 'attachment count' ? 5 : 1 }, () =>
      bed.transport.asset({ data: Buffer.from('A document requiring private storage.') }),
    );

    await connectIntegration(bed, 'discord');

    await sendMedia(bed, 'discord', assets);

    await expect.poll(() => outgoingMessages(bed, 'discord'), { timeout: 5000 }).toHaveLength(1);
    expect(outgoingMessages(bed, 'discord')[0]?.body.content).toContain(
      'I could not process the attachment.',
    );
    await expect
      .poll(() => mediaState(bed).events[0], { timeout: 5000 })
      .toMatchObject({
        state: 'failed',
        preparedInput: null,
        artifacts: {},
        turnId: null,
      });
    expect(mediaFiles(bed)).toEqual(before);
    expect(prompts(bed)).toEqual([]);
    expect(mediaState(bed).turns).toEqual([]);
    expect(bed.transport.requests).toHaveLength(quota === 'attachment count' ? 0 : 1);
  },
);
