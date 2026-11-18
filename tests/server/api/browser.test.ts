import WebSocket from 'ws';

import type { JsonObject } from '../../../src/domain/sessions/index.ts';
import type {
  BrowserClientMessage,
  BrowserServerMessage,
  BrowserState,
  BrowserViewerAdmission,
} from '../../../src/shared/browser.ts';
import { httpResults, snapshot, submitPrompt } from '../../support/bots/fixtures.ts';
import { createConversation, test } from '../../support/fixtures.ts';
import { webSocketUpgrade } from '../../support/security/transport.ts';
import { configureBridge } from '../../support/webhooks/bridge.ts';

const path = '/api/internal/browser/mcp';
const initialize: JsonObject = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'fixture', version: '1' },
  },
};

test('browser MCP authenticates the real Pi bridge, rejects forged scope and strict payloads without launching a browser', async ({
  bed,
  expect,
}) => {
  const { session } = await createConversation(bed);
  configureBridge(bed, {
    [session.id]: [
      { path, method: 'POST', json: initialize },
      { path, method: 'POST', json: { jsonrpc: '2.0', id: 2, method: 'ping' } },
      { path, method: 'POST', json: { jsonrpc: '2.0', method: 'notifications/initialized' } },
      { path, method: 'POST', json: initialize, headers: { authorization: 'Bearer forged' } },
      { path, method: 'POST', json: initialize, headers: { 'x-matato-pi-session': 'other' } },
      {
        path,
        method: 'POST',
        json: { jsonrpc: '2.0', id: 3, method: 'tools/list', params: { generation: 'forged' } },
      },
      {
        path,
        method: 'POST',
        json: {
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'browser_snapshot', arguments: {}, extra: true },
        },
      },
      { path, method: 'POST', json: { jsonrpc: '2.0', id: 5, method: 'tools/call' } },
      { path: `${path}?generation=forged`, method: 'POST', json: initialize },
      { path, method: 'GET' },
    ],
  });

  await submitPrompt(bed, session.id, 'Check the browser handshake.');
  await expect.poll(() => httpResults(bed, session.id)).toHaveLength(10);
  const results = httpResults(bed, session.id);

  expect(results.map((result) => result.status)).toEqual([
    200, 200, 204, 401, 403, 422, 422, 422, 422, 404,
  ]);
  expect(results[0]).toMatchObject({
    cacheControl: 'no-store',
    body: {
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'matato-browser', version: '1' },
      },
    },
  });
  expect(results[1].body).toEqual({ jsonrpc: '2.0', id: 2, result: {} });
  expect(results[2].body).toBeNull();
  const metadata = await bed.json<BrowserState>(`/api/ui/sessions/${session.id}/browser`);
  expect(metadata).toMatchObject({
    sessionId: session.id,
    status: 'not-started',
    tabs: [],
    generation: expect.any(String),
  });
  expect((await bed.request(path, { method: 'POST', json: initialize })).status).toBe(401);
});

test('viewers cannot start browsers, require exact Origin, and admit only a first-message capability', async ({
  bed,
  expect,
}) => {
  const { session } = await createConversation(bed);
  const browserPath = `/api/ui/sessions/${session.id}/browser`;
  expect(await bed.json<BrowserState>(browserPath)).toMatchObject({
    status: 'not-started',
    tabs: [],
  });
  expect((await bed.request(`${browserPath}/admission`, { method: 'POST', json: {} })).status).toBe(
    409,
  );
  expect(
    (
      await bed.request(`${browserPath}/admission`, {
        method: 'POST',
        json: { sessionId: session.id },
      })
    ).status,
  ).toBe(422);
  expect(await webSocketUpgrade(`${bed.url}${browserPath}/view`)).toBe(403);
  expect(await webSocketUpgrade(`${bed.url}${browserPath}/view`, { Origin: 'null' })).toBe(403);
  expect(
    await webSocketUpgrade(`${bed.url}${browserPath}/view?token=forged`, { Origin: bed.url }),
  ).toBe(422);

  const url = new URL(`${browserPath}/view`, bed.url);
  url.protocol = 'ws:';
  const socket = new WebSocket(url, { origin: bed.url });
  const closed = new Promise<number>((resolve, reject) => {
    socket.on('error', reject);
    socket.on('close', resolve);
  });
  socket.on('open', () => socket.send(JSON.stringify({ type: 'take' })));
  expect(await closed).toBe(1008);
  expect(await bed.json<BrowserState>(browserPath)).toMatchObject({
    status: 'not-started',
    tabs: [],
  });
});

function viewerSocket(address: string, origin: string) {
  const url = new URL(address);
  url.protocol = 'ws:';
  const socket = new WebSocket(url, { origin });
  const messages: Array<Exclude<BrowserServerMessage, { type: 'frame' }>> = [];
  let framed = false;
  socket.on('message', (data) => {
    const message: BrowserServerMessage = JSON.parse(data.toString());
    if (message.type === 'frame') framed = true;
    else messages.push(message);
  });
  const opened = new Promise<void>((resolve, reject) => {
    socket.on('open', resolve);
    socket.on('error', reject);
  });
  return {
    socket,
    messages,
    opened,
    framed: () => framed,
    send: (message: BrowserClientMessage) => socket.send(JSON.stringify(message)),
  };
}

test(
  'the real scoped broker launches one sandboxed browser, streams to viewers, and only the disconnected lease owner can return it',
  { timeout: 30_000 },
  async ({ bed, expect, onTestFinished }) => {
    const { session } = await createConversation(bed);
    configureBridge(bed, {
      [session.id]: [
        { path, method: 'POST', json: { jsonrpc: '2.0', id: 7, method: 'tools/list' } },
      ],
    });
    const activeBrowsers = '/api/ui/browser/status';
    expect(await bed.json(activeBrowsers)).toEqual({ sessions: [] });
    await submitPrompt(bed, session.id, 'Open the scoped browser.');
    await expect.poll(() => httpResults(bed, session.id), { timeout: 20_000 }).toHaveLength(1);
    expect(httpResults(bed, session.id)[0]).toMatchObject({
      status: 200,
      body: { id: 7, result: { tools: expect.any(Array) } },
    });
    expect(await bed.json(activeBrowsers)).toEqual({ sessions: [session.id] });
    const browserPath = `/api/ui/sessions/${session.id}/browser`;
    expect(await bed.json<BrowserState>(browserPath)).toMatchObject({
      status: 'watching',
      tabs: [{ url: 'about:blank' }],
    });
    const connect = async () => {
      const admission = await bed.json<BrowserViewerAdmission>(`${browserPath}/admission`, {
        method: 'POST',
        json: {},
      });
      const viewer = viewerSocket(`${bed.url}${browserPath}/view`, bed.url);
      onTestFinished(() => viewer.socket.terminate());
      await viewer.opened;
      viewer.send({ type: 'admit', token: admission.token });
      await expect.poll(viewer.framed, { timeout: 3000 }).toBe(true);
      return viewer;
    };
    const owner = await connect();
    owner.send({ type: 'take' });
    await expect.poll(() => owner.messages.some((message) => message.type === 'lease')).toBe(true);
    const lease = owner.messages.find((message) => message.type === 'lease');
    if (!lease || lease.type !== 'lease') throw new Error('Missing lease');
    const observer = await connect();
    observer.send({ type: 'take' });
    await expect
      .poll(() => observer.messages.some((message) => message.type === 'error'))
      .toBe(true);
    const closed = new Promise<void>((resolve) => owner.socket.once('close', () => resolve()));
    owner.socket.close();
    await closed;
    await expect
      .poll(async () => (await bed.json<BrowserState>(browserPath)).status)
      .toBe('disconnected');
    const reconnected = await connect();
    reconnected.send({ type: 'return', lease: 'forged' });
    await expect
      .poll(() => reconnected.messages.some((message) => message.type === 'error'))
      .toBe(true);
    reconnected.send({ type: 'return', lease: lease.lease });
    await expect
      .poll(async () => (await bed.json<BrowserState>(browserPath)).status)
      .toBe('watching');
    expect(observer.messages.some((message) => message.type === 'lease')).toBe(false);

    expect(
      (
        await bed.request(`/api/ui/sessions/${session.id}`, {
          method: 'PATCH',
          json: { archived_at: '2026-11-18T00:00:00.000Z' },
        })
      ).status,
    ).toBe(200);
    await expect
      .poll(() => reconnected.messages.some((message) => message.type === 'ended'))
      .toBe(true);
    expect(
      (await bed.request(`${browserPath}/admission`, { method: 'POST', json: {} })).status,
    ).toBe(404);
    expect(
      (
        await bed.request(`/api/ui/sessions/${session.id}`, {
          method: 'PATCH',
          json: { archived_at: null },
        })
      ).status,
    ).toBe(200);
    expect(await bed.json<BrowserState>(browserPath)).toMatchObject({ status: 'ended', tabs: [] });
    expect(await bed.json(activeBrowsers)).toEqual({ sessions: [] });
    expect(
      (await bed.request(`${browserPath}/admission`, { method: 'POST', json: {} })).status,
    ).toBe(409);
  },
);

test('scoped end rejects stale browser identities and both end and runtime stop revoke ownership', async ({
  bed,
  expect,
}) => {
  bed.pi.configure({ turns: [{ text: 'Ready.' }] });
  const { session } = await createConversation(bed);
  await submitPrompt(bed, session.id);
  await expect.poll(async () => (await snapshot(bed, session.id)).view.status).toBe('settled');
  const browserPath = `/api/ui/sessions/${session.id}/browser`;
  const before = await bed.json<BrowserState>(browserPath);
  expect(before.generation).toEqual(expect.any(String));

  const scope = { generation: before.generation, browserId: before.browserId };
  for (const forged of [
    { ...scope, generation: 'stale' },
    { ...scope, browserId: 'stale' },
  ]) {
    expect((await bed.request(`${browserPath}/end`, { method: 'POST', json: forged })).status).toBe(
      409,
    );
    expect(await bed.json<BrowserState>(browserPath)).toEqual(before);
  }
  expect((await bed.request(`${browserPath}/end`, { method: 'POST', json: scope })).status).toBe(
    204,
  );
  expect(await bed.json<BrowserState>(browserPath)).toMatchObject({
    generation: before.generation,
    status: 'ended',
  });
  expect((await bed.request(`${browserPath}/admission`, { method: 'POST', json: {} })).status).toBe(
    409,
  );
  await submitPrompt(bed, session.id);
  const after = await bed.json<BrowserState>(browserPath);
  expect(after.generation).not.toBe(before.generation);
  expect(after.status).toBe('not-started');
  expect((await bed.request(`${browserPath}/end`, { method: 'POST', json: scope })).status).toBe(
    409,
  );
  expect(await bed.json<BrowserState>(browserPath)).toEqual(after);
  expect(
    (await bed.request(`/api/ui/sessions/${session.id}/stop`, { method: 'POST' })).status,
  ).toBe(204);
  expect(await bed.json<BrowserState>(browserPath)).toMatchObject({
    generation: after.generation,
    status: 'ended',
  });
});
