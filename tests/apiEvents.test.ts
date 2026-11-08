import type { RawData, WebSocket } from 'ws';
import { expect, test, vi } from 'vitest';

import type { SessionListener } from '../src/domain/sessions/types.ts';
import type { Snapshot, SnapshotEvent } from '../src/ui/apiTypes.ts';
import { createSnapshots, sendSnapshot, type LiveSocket } from '../src/server/api/events.ts';
import { apiFixture } from './apiFixture.ts';

function nextFrame(socket: WebSocket): Promise<SnapshotEvent> {
  return new Promise((resolve) =>
    socket.once('message', (data: RawData) =>
      resolve(JSON.parse(data.toString()) as SnapshotEvent),
    ),
  );
}

async function openEvents(app: Awaited<ReturnType<typeof apiFixture>>['app'], sessionId: string) {
  let first!: Promise<SnapshotEvent>;
  const socket = await app.injectWS(
    `/api/ui/events?session_id=${sessionId}`,
    {},
    {
      onInit: (client) => {
        first = nextFrame(client);
      },
    },
  );

  return { socket, first };
}

async function closeEvents(app: Awaited<ReturnType<typeof apiFixture>>['app'], socket: WebSocket) {
  const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
  const serverSocket = [...app.websocketServer.clients][0];

  socket.close();
  serverSocket.terminate();
  await closed;
}

test('WebSocket streams full monotonic snapshots, translates hints and unsubscribes on close', async () => {
  const { app, services } = await apiFixture();
  const session = await services.sessions.createForAgent(
    services.agents.create({ name: 'Events fixture' }).id,
    {
      start: false,
    },
  );
  let snapshot = services.sessions.snapshot(session.id);

  vi.spyOn(services.sessions, 'snapshot').mockImplementation(() => snapshot);

  let listener: SessionListener = () => {};
  let didUnsubscribe!: () => void;
  const unsubscribed = new Promise<void>((resolve) => {
    didUnsubscribe = resolve;
  });
  const unsubscribe = vi.fn(didUnsubscribe);

  vi.spyOn(services.sessions, 'subscribe').mockImplementation((_id, callback) => {
    listener = callback;

    return unsubscribe;
  });

  const { socket, first } = await openEvents(app, session.id);
  const initial = await first;

  expect(initial).toMatchObject({ type: 'snapshot', sequence: 0, session_id: session.id });

  snapshot = { ...snapshot, sequence: 1 };

  const editor = nextFrame(socket);

  await listener({
    sessionId: session.id,
    sequence: 1,
    update: {
      type: 'hint',
      event: {
        type: 'extension_ui_request',
        id: 'editor',
        method: 'set_editor_text',
        text: 'Recovered draft',
      },
    },
  });

  expect(await editor).toMatchObject({
    type: 'change',
    sequence: 1,
    view: { editor_text: { id: '1:editor', text: 'Recovered draft' } },
  });

  snapshot = { ...snapshot, sequence: 2 };

  const title = nextFrame(socket);

  await listener({
    sessionId: session.id,
    sequence: 2,
    update: {
      type: 'hint',
      event: { type: 'extension_ui_request', id: 'title', method: 'setTitle', title: 'Renamed' },
    },
  });

  expect(await title).toMatchObject({
    sequence: 2,
    view: { title: 'Renamed', editor_text: { text: 'Recovered draft' } },
  });

  snapshot = { ...snapshot, sequence: 140 };

  const resync = nextFrame(socket);

  await listener({ sessionId: session.id, sequence: 140, update: { type: 'resync' } });

  expect(await resync).toMatchObject({
    type: 'snapshot',
    sequence: 140,
    view: { title: 'Renamed' },
  });

  await closeEvents(app, socket);
  await unsubscribed;

  expect(unsubscribe).toHaveBeenCalledOnce();

  const { socket: reconnect, first: reconnectFrame } = await openEvents(app, session.id);

  expect(await reconnectFrame).toMatchObject({
    type: 'snapshot',
    sequence: 140,
    view: { editor_text: { id: '1:editor' }, title: 'Renamed' },
  });

  reconnect.terminate();
});

test('slow and oversized websocket consumers are closed rather than buffered without bounds', async () => {
  const { services } = await apiFixture();
  const session = await services.sessions.createForAgent(
    services.agents.create({ name: 'Events fixture' }).id,
    {
      start: false,
    },
  );
  const snapshot = createSnapshots(services.sessions).get(session.id) satisfies Snapshot;
  const socket: LiveSocket = {
    readyState: 1,
    bufferedAmount: 8 * 1024 * 1024,
    send: vi.fn(),
    close: vi.fn(),
    terminate: vi.fn(),
  };

  await sendSnapshot(socket, { ...snapshot, type: 'snapshot', session_id: session.id });

  expect(socket.send).not.toHaveBeenCalled();
  expect(socket.close).toHaveBeenCalledWith(1013, 'Reconnect to resynchronize');
  expect(socket.terminate).toHaveBeenCalledOnce();
});
