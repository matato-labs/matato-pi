import type { RawData, WebSocket } from 'ws';
import { expect, test, vi } from 'vitest';

import { createSnapshots } from '../src/server/api/events.ts';
import type { SessionListener, SessionView } from '../src/domain/sessions/index.ts';
import type { Snapshot, SnapshotEvent } from '../src/shared/apiTypes.ts';
import { applySessionChange } from '../src/shared/sessionProtocol.ts';
import { parseSessionEvent } from '../src/shared/sessionValidation.ts';
import { apiFixture } from './apiFixture.ts';

async function fixture(count = 125) {
  const f = await apiFixture();
  const session = await f.sessions.createForAgent(
    f.services.agents.create({ name: 'History' }).id,
    { start: false },
  );
  const raw = f.sessions.snapshot(session.id);
  raw.view.messages = Array.from({ length: count }, (_, index) => ({
    role: 'user',
    content: `Message ${index}`,
  }));
  const reads = vi.spyOn(f.sessions, 'snapshot').mockReturnValue(raw);

  return { ...f, id: session.id, raw, reads, url: `/api/ui/sessions/${session.id}/snapshot` };
}

test('HTTP pages use stable exclusive absolute offsets and legacy requests return full history', async () => {
  const { app, url, raw, sessions } = await fixture();
  const display = vi.spyOn(sessions, 'displayView');
  const latest = (await app.inject(`${url}?history_limit=50`)).json<Snapshot>();

  expect(latest.history).toEqual({ start: 75, end: 125, total: 125 });
  expect(latest.view.messages).toEqual(raw.view.messages.slice(75));
  expect(display.mock.calls.at(-1)?.[1].messages).toHaveLength(50);

  const older = (await app.inject(`${url}?history_limit=50&before=75`)).json<Snapshot>();
  expect(older.history).toEqual({ start: 25, end: 75, total: 125 });
  expect(older.view.messages).toEqual(raw.view.messages.slice(25, 75));

  raw.view.messages.push({ role: 'user', content: 'New message' });
  const stable = (await app.inject(`${url}?history_limit=50&before=75`)).json<Snapshot>();
  expect(stable.history).toEqual({ start: 25, end: 75, total: 126 });
  expect(stable.view.messages).toEqual(older.view.messages);

  const legacy = (await app.inject(url)).json<Snapshot>();
  expect(legacy.history).toBeUndefined();
  expect(legacy.view.messages).toEqual(raw.view.messages);
});

test.each([
  [0, '', { start: 0, end: 0, total: 0 }],
  [3, '&before=0', { start: 0, end: 0, total: 3 }],
  [3, '&before=1', { start: 0, end: 1, total: 3 }],
  [3, '&before=3', { start: 0, end: 3, total: 3 }],
] as const)('HTTP handles count %i and boundary %s', async (count, suffix, history) => {
  const { app, url, raw } = await fixture(count);
  const response = await app.inject(`${url}?history_limit=100${suffix}`);

  expect(response.statusCode).toBe(200);
  expect(response.json<Snapshot>().history).toEqual(history);
  expect(response.json<Snapshot>().view.messages).toEqual(raw.view.messages.slice(0, history.end));
});

test.each([
  'history_limit=0',
  'history_limit=101',
  'history_limit=-1',
  'history_limit=1.5',
  'history_limit=1e1',
  'history_limit=',
  'history_limit=no',
  'history_limit=9007199254740992',
  'history_limit=1&history_limit=2',
  'history_limit=50&before=-1',
  'history_limit=50&before=126',
  'history_limit=50&before=0.5',
  'history_limit=50&before=1e1',
  'history_limit=50&before=',
  'history_limit=50&before=no',
  'history_limit=50&before=9007199254740992',
  'history_limit=50&before=1&before=2',
])('HTTP rejects invalid history query %s', async (query) => {
  const { app, url } = await fixture();

  expect((await app.inject(`${url}?${query}`)).statusCode).toBe(422);
});

function addTools(view: SessionView): void {
  for (const id of ['old', 'shown', 'partial', 'running', 'preparing'])
    view.tools[id] = {
      id,
      name: 'bash',
      args: 'base',
      result: { content: [{ type: 'text', text: 'base' }] },
      status: id === 'running' || id === 'preparing' ? id : 'done',
      error: false,
    };

  view.tool_order = ['old', 'shown', 'partial', 'running', 'preparing'];
  view.partial.blocks[0] = { type: 'tool_call', content: 'partial' };
  view.messages[0] = {
    role: 'assistant',
    content: [{ type: 'toolCall', id: 'old', name: 'bash', arguments: {} }],
  };
  view.messages[1] = {
    role: 'assistant',
    content: [{ type: 'toolCall', id: 'shown', name: 'bash', arguments: { command: 'pwd' } }],
  };
}

test('slicing precedes normalization and retains referenced, partial and non-done tool baselines', async () => {
  const { sessions, id, raw } = await fixture(2);
  addTools(raw.view);
  // An excluded message must never reach display normalization.
  Object.defineProperty(raw.view.messages[0], 'content', {
    get: () => {
      throw new Error('Excluded message normalized');
    },
  });
  const snapshot = createSnapshots(sessions).get(id, { history_limit: '1' });

  expect(snapshot.view.messages[0]?.content).toEqual([
    { type: 'toolCall', id: 'shown', name: 'bash', arguments: '{"command":"pwd"}' },
  ]);
  expect(Object.keys(snapshot.view.tools ?? {})).toEqual([
    'shown',
    'partial',
    'running',
    'preparing',
  ]);
  expect(snapshot.view.tool_order).toEqual(['shown', 'partial', 'running', 'preparing']);
  expect(Object.keys(raw.view.tools)).toHaveLength(5);
  expect(raw.view.messages).toHaveLength(2);
  const empty = createSnapshots(sessions).get(id, { history_limit: '1', before: '0' });
  expect(empty.view.messages).toEqual([]);
  expect(empty.view.tool_order).toEqual(['partial', 'running', 'preparing']);

  const next = applySessionChange(snapshot, {
    type: 'change',
    sequence: 1,
    change: {
      tools: { partial: { argsDelta: '+' }, running: { resultDelta: '+' } },
      messages: [{ role: 'assistant', content: 'Appended' }],
    },
  });
  expect(next.view.tools?.partial?.args).toBe('base+');
  expect(next.view.tools?.running?.result?.content[0]?.text).toBe('base+');
  expect(next.history).toEqual({ start: 1, end: 3, total: 3 });
});

function nextFrame(socket: WebSocket, id: string): Promise<SnapshotEvent> {
  return new Promise((resolve, reject) => {
    socket.once('message', (data: RawData) => {
      try {
        resolve(parseSessionEvent(data.toString(), id)!);
      } catch (error) {
        reject(error);
      }
    });
  });
}

function expectSnapshot(
  event: SnapshotEvent,
): asserts event is Extract<SnapshotEvent, { type: 'snapshot' }> {
  expect(event.type).toBe('snapshot');
  if (event.type !== 'snapshot') throw new Error('Expected snapshot');
}

function expectedHistory(limit: string | undefined, total: number): Snapshot['history'] {
  return limit ? { start: total - 50, end: total, total } : undefined;
}

test.each([undefined, '50'])(
  'WS initial and recovery snapshots honor limit %s; changes stay unchanged',
  async (limit) => {
    const { app, sessions, id, raw, reads } = await fixture();
    let listener: SessionListener = () => {};
    vi.spyOn(sessions, 'subscribe').mockImplementation((_id, callback) => {
      listener = callback;

      return () => {};
    });
    let first!: Promise<SnapshotEvent>;
    const suffix = limit ? `&history_limit=${limit}` : '';
    const socket = await app.injectWS(
      `/api/ui/events?session_id=${id}${suffix}`,
      {},
      {
        onInit: (client) => {
          first = nextFrame(client, id);
        },
      },
    );

    try {
      const initial = await first;
      expectSnapshot(initial);
      expect(initial.history).toEqual(expectedHistory(limit, 125));
      expect(initial.view.messages).toHaveLength(limit ? 50 : 125);
      reads.mockClear();

      const change = { messages: [{ role: 'user', content: 'Appended' }] };
      const changed = nextFrame(socket, id);
      await listener({ sessionId: id, sequence: 1, update: { type: 'view_changed' }, change });
      const event = await changed;
      expect(event).toEqual({ type: 'change', session_id: id, sequence: 1, change });
      expect(reads).not.toHaveBeenCalled();
      if (event.type !== 'change') throw new Error('Expected change');
      expect(applySessionChange(initial, event).history).toEqual(
        initial.history ? { ...initial.history, end: 126, total: 126 } : undefined,
      );

      raw.sequence = 7;
      raw.view.messages.push(...change.messages);
      const recovered = nextFrame(socket, id);
      await listener({ sessionId: id, sequence: 4, update: { type: 'resync' } });
      const recovery = await recovered;
      expectSnapshot(recovery);
      expect(recovery.sequence).toBe(7);
      expect(recovery.history).toEqual(expectedHistory(limit, 126));
      expect(recovery.view.messages).toEqual(raw.view.messages.slice(limit ? 76 : 0));
    } finally {
      socket.terminate();
      for (const client of app.websocketServer.clients) client.terminate();
    }
  },
);

test.each(['0', '101', '-1', '1.5', '', 'no'])(
  'WS rejects invalid limit %s before upgrade',
  async (limit) => {
    const { app, id } = await fixture();
    const response = await app.inject(`/api/ui/events?session_id=${id}&history_limit=${limit}`);

    expect(response.statusCode).toBe(422);
  },
);
