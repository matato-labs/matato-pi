import type { RawData, WebSocket } from 'ws';
import { expect, test, vi } from 'vitest';

import type { SnapshotEvent } from '../src/shared/apiTypes.ts';
import { parseSessionEvent } from '../src/shared/sessionValidation.ts';
import { apiFixture } from './apiFixture.ts';

function next(socket: WebSocket, id: string): Promise<SnapshotEvent> {
  return new Promise((resolve, reject) =>
    socket.once('message', (data: RawData) => {
      try {
        resolve(parseSessionEvent(data.toString(), id)!);
      } catch (error) {
        reject(error);
      }
    }),
  );
}

async function fixture(content = 'message', count = 125) {
  const f = await apiFixture();
  const session = await f.sessions.createForAgent(
    f.services.agents.create({ name: 'Socket reads' }).id,
    { start: false },
  );
  const raw = f.sessions.snapshot(session.id);
  raw.view.messages = Array.from({ length: count }, (_, index) => ({
    role: 'assistant',
    content: `${index}:${content}`,
  }));
  vi.spyOn(f.sessions, 'snapshot').mockReturnValue(raw);
  let first!: Promise<SnapshotEvent>;
  const socket = await f.app.injectWS(
    `/api/ui/events?session_id=${session.id}`,
    {},
    {
      onInit: (client) => {
        first = next(client, session.id);
      },
    },
  );
  const initial = await first;

  return {
    ...f,
    socket,
    initial,
    raw,
    id: session.id,
    close: () => {
      socket.terminate();
      for (const client of f.app.websocketServer.clients) client.terminate();
    },
  };
}

test('one socket sends bounded initial history, correlated older pages, recovery, and live changes', async () => {
  const f = await fixture();
  try {
    expect(f.initial).toMatchObject({
      type: 'snapshot',
      history: { start: 75, end: 125, total: 125 },
    });
    let response = next(f.socket, f.id);
    f.socket.send(JSON.stringify({ type: 'history', request_id: 7, before: 75, limit: 50 }));
    expect(await response).toMatchObject({
      type: 'history',
      request_id: 7,
      history: { start: 25, end: 75, total: 125 },
      view: { messages: f.raw.view.messages.slice(25, 75) },
    });
    response = next(f.socket, f.id);
    f.socket.send(JSON.stringify({ type: 'snapshot' }));
    expect(await response).toMatchObject({ type: 'snapshot', history: { start: 75 } });
    response = next(f.socket, f.id);
    f.sessions.rename(f.id, 'Live name');
    expect(await response).toMatchObject({ type: 'change', metadata: { name: 'Live name' } });
  } finally {
    f.close();
  }
});

test.each([
  '{}',
  'null',
  '{',
  JSON.stringify({ type: 'command', command: { type: 'abort' } }),
  JSON.stringify({ type: 'snapshot', session_id: 'other' }),
  ...[-1, 0, 101, 0.5, '50'].map((limit) =>
    JSON.stringify({ type: 'history', request_id: 1, before: 75, limit }),
  ),
  JSON.stringify({ type: 'history', request_id: -1, before: 75, limit: 50 }),
  JSON.stringify({ type: 'history', request_id: 1, before: -1, limit: 50 }),
])('rejects invalid socket reads without running a command: %s', async (request) => {
  const f = await fixture();
  const command = vi.spyOn(f.sessions, 'command');
  try {
    const closed = new Promise<number>((resolve) => f.socket.once('close', resolve));
    f.socket.send(request);
    expect(await closed).toBe(1008);
    expect(command).not.toHaveBeenCalled();
  } finally {
    f.close();
  }
});

test('reports invalid offsets as correlated read errors and permits retry on the same socket', async () => {
  const f = await fixture();
  try {
    let response = next(f.socket, f.id);
    f.socket.send(JSON.stringify({ type: 'history', request_id: 1, before: 126, limit: 50 }));
    expect(await response).toMatchObject({ type: 'error', request_id: 1 });
    response = next(f.socket, f.id);
    f.socket.send(JSON.stringify({ type: 'history', request_id: 2, before: 75, limit: 50 }));
    expect(await response).toMatchObject({
      type: 'history',
      request_id: 2,
      history: { start: 25 },
    });
  } finally {
    f.close();
  }
});

test('reduces large multi-message pages before sending and reports an oversized individual value once', async () => {
  const f = await fixture('x'.repeat(200_000), 50);
  try {
    expect(f.initial.type).toBe('snapshot');
    if (f.initial.type !== 'snapshot') throw new Error('Missing initial page');
    expect(f.initial.view.messages.length).toBeGreaterThan(0);
    expect(f.initial.view.messages.length).toBeLessThan(50);
    expect(f.initial.history?.end).toBe(50);
    expect(Buffer.byteLength(JSON.stringify(f.initial))).toBeLessThan(8 * 1024 * 1024);
    f.raw.view.messages[49] = { role: 'assistant', content: 'x'.repeat(8 * 1024 * 1024) };
    const response = next(f.socket, f.id);
    f.socket.send(JSON.stringify({ type: 'snapshot' }));
    expect(await response).toMatchObject({
      type: 'error',
      error: expect.stringContaining('8 MiB'),
    });
    expect(f.socket.readyState).toBe(1);
  } finally {
    f.close();
  }
});

test.each([
  {
    type: 'history',
    sequence: 0,
    request_id: -1,
    history: { start: 0, end: 0, total: 0 },
    view: { status: 'stopped', messages: [] },
  },
  { type: 'history', sequence: 0, request_id: 1, view: { status: 'stopped', messages: [] } },
  { type: 'error', sequence: 0, error: {} },
  { type: 'error', sequence: 0, error: 'Failure', request_id: 0.5 },
])('validates socket read responses before UI use: %j', (event) => {
  expect(() => parseSessionEvent(JSON.stringify(event), 'chat')).toThrow();
});
