import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { connectIntegration, outgoingMessages } from '../../support/channels/fixtures.ts';
import { prompts, sendMedia, test } from '../../support/media/fixtures.ts';
import { mediaFiles, mediaState } from '../../support/media/observations.ts';
import { png } from '../../support/media/transportServer.ts';

const providers = ['discord', 'telegram'] as const;

test.concurrent.for(providers)(
  '%s images and documents reach Pi with sniffed MIME and private opaque storage',
  { timeout: 20_000 },
  async (provider, { mediaBed: bed, expect }) => {
    const document = Buffer.from('Private document bytes, not the claimed PNG.');
    const image = bed.transport.asset();
    const file = bed.transport.asset({ data: document });

    bed.pi.configure({ turns: [{ text: 'Both attachments received.' }] });
    await connectIntegration(bed, provider);

    await sendMedia(bed, provider, [image, file]);

    await expect.poll(() => outgoingMessages(bed, provider), { timeout: 5000 }).toHaveLength(1);
    expect(outgoingMessages(bed, provider)[0].body).toMatchObject(
      provider === 'discord'
        ? { content: 'Both attachments received.' }
        : { text: 'Both attachments received.' },
    );
    expect(prompts(bed)).toHaveLength(1);
    expect(prompts(bed)[0]).toMatchObject({
      images: [{ type: 'image', mimeType: 'image/png', data: png.toString('base64') }],
      message: expect.stringContaining('Inspect these attachments.'),
    });
    const files = mediaFiles(bed);
    const path = join(bed.mediaRoot, files[0]!);

    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(readFileSync(path)).toEqual(document);
    expect(statSync(bed.mediaRoot).mode & 0o777).toBe(0o700);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(prompts(bed)[0]?.message).toContain(
      `[Private attachment path: ${JSON.stringify(path)}; application/octet-stream; ${document.length} bytes]`,
    );
    expect(prompts(bed)[0]?.message).not.toContain('provider-traversal');
    expect(prompts(bed)[0]?.message).not.toContain('https://');
    expect(existsSync(join(dirname(bed.mediaRoot), 'provider-traversal.png'))).toBe(false);
    const state = mediaState(bed);

    expect(state.turns).toHaveLength(1);
    expect(state.events[0]).toMatchObject({ artifacts: { [files[0]!]: true } });
    expect(state.sessions).toHaveLength(1);
    expect(state.sessions[0]?.transcript).toContain(path);
    expect(state.sessions[0]?.transcript).toContain('Both attachments received.');
    expect(bed.transport.requests.map((request) => request.servername)).toEqual(
      provider === 'discord'
        ? ['cdn.discordapp.com', 'cdn.discordapp.com']
        : ['api.telegram.org', 'api.telegram.org', 'api.telegram.org', 'api.telegram.org'],
    );
    expect(bed.transport.requests.every((request) => request.acceptEncoding === 'identity')).toBe(
      true,
    );
    if (provider === 'telegram') {
      expect(bed.transport.requests.map((request) => request.method)).toEqual([
        'POST',
        'GET',
        'POST',
        'GET',
      ]);
    }
    expect(bed.cli.stderr).toBe('');

    await bed.restart();

    expect(mediaFiles(bed)).toEqual(files);
    expect(mediaState(bed).turns).toHaveLength(1);
    expect(mediaState(bed).sessions[0]?.transcript).toContain(path);
    expect(readFileSync(path)).toEqual(document);
  },
);

test.concurrent('partial multi-attachment failure deletes false candidates but retains prior history', async ({
  mediaBed: bed,
  expect,
}) => {
  const retainedBytes = Buffer.from('Retain this document for conversation history.');
  const retained = bed.transport.asset({ data: retainedBytes });

  bed.pi.configure({ turns: [{ text: 'Retained document received.' }] });
  await connectIntegration(bed, 'discord');
  await sendMedia(bed, 'discord', [retained]);
  await expect.poll(() => outgoingMessages(bed, 'discord'), { timeout: 5000 }).toHaveLength(1);
  const retainedFiles = mediaFiles(bed);
  const candidate = bed.transport.asset({ data: Buffer.from('Temporary candidate document.') });
  const rejected = bed.transport.asset({ status: 413, hold: 'headers' });

  await sendMedia(bed, 'discord', [candidate, rejected], { id: 2 });

  await expect
    .poll(() => bed.transport.requests.some((request) => request.path === rejected.path), {
      timeout: 5000,
    })
    .toBe(true);
  const preparing = mediaState(bed).events.find((event) => event.messageId === '2');

  expect(preparing?.state).toBe('preparing');
  expect(Object.values(preparing?.artifacts ?? {})).toEqual([false]);
  expect(mediaFiles(bed)).toHaveLength(2);
  bed.transport.release(rejected.path);

  await expect.poll(() => outgoingMessages(bed, 'discord'), { timeout: 5000 }).toHaveLength(2);
  await expect.poll(() => mediaFiles(bed), { timeout: 5000 }).toEqual(retainedFiles);
  await expect
    .poll(() => mediaState(bed).events.find((event) => event.messageId === '2'), {
      timeout: 5000,
    })
    .toMatchObject({
      state: 'failed',
      preparedInput: null,
      artifacts: {},
      turnId: null,
    });
  const state = mediaState(bed);

  expect(state.events[0]?.artifacts).toEqual({ [retainedFiles[0]!]: true });
  expect(readFileSync(join(bed.mediaRoot, retainedFiles[0]!))).toEqual(retainedBytes);
  expect(state.turns).toHaveLength(1);
  expect(prompts(bed)).toHaveLength(1);
  expect(state.sessions[0]?.transcript).toContain('Retained document received.');
  expect(state.sessions[0]?.transcript).not.toContain('Temporary candidate document.');
  expect(outgoingMessages(bed, 'discord')[1]?.body.content).toContain(
    'I could not process the attachment.',
  );
}, 15_000);

test.concurrent('disconnect during preparation aborts the TLS stream and reconnect accepts fresh media only', async ({
  mediaBed: bed,
  expect,
}) => {
  const held = bed.transport.asset({ hold: 'body', chunked: true });

  bed.pi.configure({ turns: [{ text: 'Fresh media received.' }] });
  const connection = await connectIntegration(bed, 'discord');
  await sendMedia(bed, 'discord', [held], { text: 'Revoked media must never reach Pi.' });
  await expect
    .poll(() => bed.transport.requests.some((request) => request.path === held.path), {
      timeout: 5000,
    })
    .toBe(true);
  expect(mediaState(bed).events[0]?.state).toBe('preparing');
  expect(prompts(bed)).toEqual([]);

  const response = await bed.request(`/api/ui/connections/${connection.id}/disconnect`, {
    method: 'POST',
  });

  expect(response.status).toBe(204);
  await expect
    .poll(() => bed.transport.requests.find((request) => request.path === held.path), {
      timeout: 5000,
    })
    .toMatchObject({ closed: true, aborted: true });
  await expect.poll(() => mediaState(bed).events[0]?.state, { timeout: 5000 }).toBe('cancelled');
  expect(mediaState(bed).events[0]).toMatchObject({
    preparedInput: null,
    artifacts: {},
    turnId: null,
  });
  expect(mediaState(bed).turns).toEqual([]);
  expect(prompts(bed)).toEqual([]);
  expect(mediaFiles(bed)).toEqual([]);

  const reconnected = await connectIntegration(bed, 'discord');
  const fresh = bed.transport.asset();

  expect(reconnected.id).toBe(connection.id);
  expect(reconnected.epoch).toBeGreaterThan(connection.epoch);
  await sendMedia(bed, 'discord', [fresh], { id: 2, text: 'Fresh authorized media.' });

  await expect.poll(() => outgoingMessages(bed, 'discord'), { timeout: 5000 }).toHaveLength(1);
  expect(outgoingMessages(bed, 'discord')[0]?.body.content).toBe('Fresh media received.');
  expect(prompts(bed)).toHaveLength(1);
  expect(prompts(bed)[0]).toMatchObject({
    message: expect.stringContaining('Fresh authorized media.'),
    images: [{ type: 'image', mimeType: 'image/png', data: png.toString('base64') }],
  });
  expect(prompts(bed)[0]?.message).not.toContain('Revoked media');
  expect(mediaState(bed).turns).toHaveLength(1);
  expect(mediaState(bed).events[0]?.state).toBe('cancelled');
  expect(mediaFiles(bed)).toEqual([]);
}, 20_000);
