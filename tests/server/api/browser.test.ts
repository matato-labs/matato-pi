import WebSocket from 'ws';

import type { BrowserState } from '../../../src/shared/browser.ts';
import { httpResults, snapshot, submitPrompt } from '../../support/bots/fixtures.ts';
import { createConversation, test } from '../../support/fixtures.ts';
import { webSocketUpgrade } from '../../support/security/transport.ts';
import { configureBridge } from '../../support/webhooks/bridge.ts';

const path = '/api/internal/browser/tools';
const call = { name: 'browser_snapshot', arguments: {} };

test('browser tools reject forged scope and invalid payloads without launching a browser', async ({
  bed,
  expect,
}) => {
  const { session } = await createConversation(bed);
  configureBridge(bed, {
    [session.id]: [
      { path, method: 'POST', json: call, headers: { authorization: 'Bearer forged' } },
      { path, method: 'POST', json: call, headers: { 'x-matato-pi-session': 'other' } },
      { path, method: 'POST', json: { ...call, generation: 'forged' } },
      { path, method: 'POST', json: { name: call.name } },
      { path: `${path}?generation=forged`, method: 'POST', json: call },
      { path, method: 'GET' },
    ],
  });

  await submitPrompt(bed, session.id, 'Check browser tool access.');
  await expect.poll(() => httpResults(bed, session.id)).toHaveLength(6);
  const results = httpResults(bed, session.id);

  expect(results.map((result) => result.status)).toEqual([401, 403, 422, 422, 422, 404]);
  const metadata = await bed.json<BrowserState>(`/api/ui/sessions/${session.id}/browser`);
  expect(metadata).toMatchObject({
    sessionId: session.id,
    status: 'not-started',
    tabs: [],
    generation: expect.any(String),
  });
  expect((await bed.request(path, { method: 'POST', json: call })).status).toBe(401);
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
  expect(await webSocketUpgrade(`${bed.url}${browserPath}/view`)).toMatchObject({ status: 403 });
  expect(await webSocketUpgrade(`${bed.url}${browserPath}/view`, { Origin: 'null' })).toMatchObject(
    { status: 403 },
  );
  expect(
    await webSocketUpgrade(`${bed.url}${browserPath}/view?token=forged`, { Origin: bed.url }),
  ).toMatchObject({ status: 422 });

  const url = new URL(`${browserPath}/view`, bed.url);
  url.protocol = 'ws:';
  const socket = new WebSocket(url, { origin: bed.url });
  const closed = new Promise<number>((resolve, reject) => {
    socket.on('error', reject);
    socket.on('close', resolve);
  });
  socket.on('open', () => socket.send(JSON.stringify({ type: 'visible', visible: true })));
  expect(await closed).toBe(1008);
  expect(await bed.json<BrowserState>(browserPath)).toMatchObject({
    status: 'not-started',
    tabs: [],
  });
});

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
