import websocket from '@fastify/websocket';
import Fastify from 'fastify';
import WebSocket from 'ws';
import { expect, onTestFinished, test } from 'vitest';

import { newView } from '../../../src/domain/sessions/state.ts';
import {
  BrowserService,
  BrowserStartupError,
  type BrowserDriver,
} from '../../../src/domain/browser/index.ts';
import type { SessionRecord } from '../../../src/domain/sessions/index.ts';
import type {
  BrowserFrameScope,
  BrowserServerMessage,
  BrowserViewerAdmission,
} from '../../../src/shared/browser.ts';
import { registerBrowser } from '../../../src/server/api/browser.ts';
import { registerErrors } from '../../../src/server/api/errors.ts';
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

async function fixture(launch?: () => Promise<BrowserDriver>) {
  const active = held<void>();
  const entered = held<void>();
  const applied: Array<string> = [];
  let released = false;
  const tabs = [{ targetId: 'owned', title: 'Fixture', url: 'about:blank', botSelected: true }];
  const driver: BrowserDriver = {
    list: async () => ({ tools: [] }),
    call: async () => ({}),
    tabs: async () => tabs,
    openLink: async (url) => {
      tabs.push({ targetId: 'link', title: 'Opened link', url: url.href, botSelected: false });
      return 'link';
    },
    closeTab: async (targetId) => {
      tabs.splice(
        tabs.findIndex((tab) => tab.targetId === targetId),
        1,
      );
    },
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
        sink({ targetId: 'owned', capturedAt: Date.now(), width: 720, height: 1280, jpeg: 'AA==' });
    },
  };
  const browser = new BrowserService({
    workspaceId: 'fixture',
    now: Date.now,
    secret: () => crypto.randomUUID(),
    launch: launch ?? (async () => driver),
  });
  browser.track(session, 'g1');
  if (!launch) await browser.bot('queue', 'g1', { type: 'list' });
  const app = Fastify({ forceCloseConnections: true });
  protectLocalServer(app);
  registerErrors(app, () => {});
  await app.register(websocket, { options: { maxPayload: 16_384 } });
  registerBrowser(app, {
    browser,
    sessions: {
      get: () => session,
      open: async () => ({ sequence: 0, view: newView() }),
      stop: async () => {
        await browser.revoke('queue', 'g1');
      },
    },
  });
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  return { browser, app, url, active, entered, applied, released: () => released };
}

test('opens and closes tabs alongside the bot tab without affecting a different runtime', async ({
  onTestFinished,
}) => {
  const bed = await fixture();
  onTestFinished(async () => {
    await bed.app.close();
    await bed.browser.close();
  });
  const path = `${bed.url}/api/ui/sessions/queue/browser`;
  const openLink = (url: string) =>
    fetch(`${path}/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });

  const opened = await openLink('https://example.com/docs');
  expect(opened.status).toBe(200);
  expect(await opened.json()).toEqual({ targetId: 'link' });
  expect((await openLink('file:///etc/hosts')).status).toBe(400);
  expect((await openLink('https://user:secret@example.com/')).status).toBe(400);

  const state = await (await fetch(path)).json();
  expect(state).toMatchObject({
    tabs: [
      { targetId: 'owned', url: 'about:blank', botSelected: true },
      { targetId: 'link', url: 'https://example.com/docs', botSelected: false },
    ],
  });

  const closeTab = (browserId: string, targetId = 'link') =>
    fetch(`${path}/close-tab`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ generation: state.generation, browserId, targetId }),
    });
  expect((await closeTab('expired-runtime')).status).toBe(409);
  expect((await (await fetch(path)).json()).tabs).toEqual(state.tabs);
  expect((await closeTab(state.browserId)).status).toBe(204);
  expect((await (await fetch(path)).json()).tabs).toEqual([state.tabs[0]]);

  expect((await closeTab(state.browserId, 'owned')).status).toBe(204);
  expect((await (await fetch(path)).json()).tabs).toEqual([]);
  expect((await openLink('https://example.com/again')).status).toBe(200);
  expect((await (await fetch(path)).json()).tabs).toMatchObject([
    { url: 'https://example.com/again' },
  ]);
});

test.each([
  ['unsupported version', new BrowserStartupError('version'), /supported system Chromium build/],
  [
    'unexpected failure',
    new Error('https://user:secret@example.invalid /private/profile raw launch error'),
    /^Could not open the link in the shared browser$/,
  ],
])(
  'reports startup failure %s safely and does not open the link',
  async (_case, failure, message) => {
    let launches = 0;
    const bed = await fixture(async () => {
      launches++;
      throw failure;
    });
    onTestFinished(async () => {
      await bed.app.close();
      await bed.browser.close();
    });
    const path = `${bed.url}/api/ui/sessions/queue/browser`;

    for (const url of ['http://127.0.0.1/first', 'http://127.0.0.1/second']) {
      const response = await fetch(`${path}/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      expect(response.status).toBe(409);
      const { error } = await response.json();
      expect(error).toMatch(message);
      expect(error).not.toMatch(/https?:|\/private\/|secret|raw launch error/);
    }
    expect(launches).toBe(1);
    expect(await (await fetch(path)).json()).toMatchObject({ status: 'unsupported', tabs: [] });
  },
);

test('queue overflow closes the viewer before a delayed close handshake and never executes unstarted input', async ({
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
  socket.on('message', (data) => {
    const message: BrowserServerMessage = JSON.parse(data.toString());
    if (message.type === 'frame') {
      const { generation, browserId, targetId, sequence } = message;
      frame.resolve({ generation, browserId, targetId, sequence });
    }
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  socket.send(JSON.stringify({ type: 'admit', token: admission.token }));
  const scope = await frame.promise;
  socket.send(JSON.stringify({ type: 'displayed', ...scope }));
  const input = (text: string) =>
    JSON.stringify({
      type: 'input',
      ...scope,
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
    .poll(() => [...bed.app.websocketServer.clients][0]?.readyState)
    .toBe(WebSocket.CLOSING);
  expect(bed.applied).toEqual([]);
  bed.active.resolve();
  await expect.poll(bed.released).toBe(true);
  expect(bed.applied).toEqual(['held']);
  expect(bed.browser.metadata('queue').status).toBe('watching');
  await expect(bed.browser.bot('queue', 'g1', { type: 'list' })).resolves.toBeDefined();
});
