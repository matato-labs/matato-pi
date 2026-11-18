import websocket from '@fastify/websocket';
import Fastify from 'fastify';
import WebSocket from 'ws';
import { expect, test } from 'vitest';

import { BrowserService, type BrowserDriver } from '../../../src/domain/browser/index.ts';
import type { SessionRecord } from '../../../src/domain/sessions/index.ts';
import type {
  BrowserFrameScope,
  BrowserServerMessage,
  BrowserState,
  BrowserViewerAdmission,
} from '../../../src/shared/browser.ts';
import { registerBrowser } from '../../../src/server/api/browser.ts';
import { protectLocalServer } from '../../../src/server/security.ts';

function held<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const session: SessionRecord = {
  id: 'queue',
  name: 'Fixture',
  agent_id: 1,
  source: 'web',
  status: 'idle',
  session_file: null,
  pi_session_id: null,
  pinned_at: null,
  archived_at: null,
  last_activity_at: null,
  created_at: '',
  updated_at: '',
  unread_turn_ids: [],
};

async function fixture() {
  const active = held<void>();
  const entered = held<void>();
  const applied: Array<string> = [];
  let released = false;
  const driver: BrowserDriver = {
    list: async () => ({ tools: [] }),
    call: async () => ({}),
    tabs: async () => [{ targetId: 'owned', title: 'Fixture', url: 'about:blank' }],
    detachBot: async () => {},
    refreshBot: async () => {},
    close: async () => {},
    releaseInputs: async () => {
      released = true;
    },
    input: async (_target, input) => {
      if (input.kind !== 'text') return;
      if (input.text === 'held') {
        entered.resolve();
        await active.promise;
      }
      applied.push(input.text);
    },
    capture: async (targets, sink) => {
      if (targets.length)
        sink({ targetId: 'owned', capturedAt: Date.now(), width: 1280, height: 720, jpeg: 'AA==' });
    },
  };
  const browser = new BrowserService({
    workspaceId: 'fixture',
    now: Date.now,
    secret: () => crypto.randomUUID(),
    launch: async () => driver,
  });
  browser.track(session, 'g1');
  await browser.bot('queue', 'g1', { type: 'list' });
  const app = Fastify({ forceCloseConnections: true });
  protectLocalServer(app);
  await app.register(websocket, { options: { maxPayload: 16_384 } });
  registerBrowser(app, {
    browser,
    sessions: {
      get: () => session,
      stop: async () => {
        await browser.revoke('queue', 'g1');
      },
    },
  });
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  return { browser, app, url, active, entered, applied, released: () => released };
}

test('queue overflow fences control before a delayed close handshake and never executes unstarted input', async ({
  onTestFinished,
}) => {
  const bed = await fixture();
  const path = `${bed.url}/api/ui/sessions/queue/browser`;
  const response = await fetch(`${path}/admission`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  const admission = (await response.json()) as BrowserViewerAdmission;
  const socket = new WebSocket(path.replace('http:', 'ws:') + '/view', { origin: bed.url });
  onTestFinished(async () => {
    bed.active.resolve();
    socket.terminate();
    await bed.browser.close();
    for (const client of bed.app.websocketServer.clients) client.terminate();
    await bed.app.close();
  });
  const frame = held<BrowserFrameScope>();
  const lease = held<string>();
  socket.on('message', (data) => {
    const message: BrowserServerMessage = JSON.parse(data.toString());
    if (message.type === 'frame') {
      const { generation, browserId, targetId, sequence } = message;
      frame.resolve({ generation, browserId, targetId, sequence });
    }
    if (message.type === 'lease') lease.resolve(message.lease);
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  socket.send(JSON.stringify({ type: 'admit', token: admission.token }));
  const scope = await frame.promise;
  socket.send(JSON.stringify({ type: 'displayed', ...scope }));
  socket.send(JSON.stringify({ type: 'take' }));
  const secret = await lease.promise;
  const input = (text: string) =>
    JSON.stringify({
      type: 'input',
      ...scope,
      lease: secret,
      scale: 1,
      offsetX: 0,
      offsetY: -100, // A scrolled image can start above the viewport.
      input: { kind: 'text', text },
    });
  socket.send(input('held'));
  await bed.entered.promise;
  socket.close = () => {}; // This owned peer deliberately withholds the close acknowledgement.

  for (let index = 0; index < 17; index++) socket.send(input('queued'));
  await expect
    .poll(async () => ((await (await fetch(path)).json()) as BrowserState).status)
    .toBe('disconnected');
  expect(bed.applied).toEqual([]);
  bed.active.resolve();
  await expect.poll(bed.released).toBe(true);
  expect(bed.applied).toEqual(['held']);
  await expect(bed.browser.bot('queue', 'g1', { type: 'list' })).rejects.toThrow(/paused/);
});
