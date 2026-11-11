import { expect, test, vi } from 'vitest';

import { hydrate, newView } from '../src/domain/sessions/state.ts';
import type { Message, SessionListener } from '../src/domain/sessions/index.ts';
import { SessionNotifications } from '../src/domain/sessions/notifications.ts';
import { SessionStreaming } from '../src/domain/sessions/streaming.ts';
import { createSnapshots, sendSnapshot, type LiveSocket } from '../src/server/api/events.ts';
import type { Snapshot, SnapshotEvent } from '../src/shared/apiTypes.ts';
import { applySessionChange, sequenceAction } from '../src/shared/sessionProtocol.ts';
import { parseSessionEvent } from '../src/shared/sessionValidation.ts';
import {
  historyFixture as sharedHistoryFixture,
  nextFrame,
  openEvents,
} from './backendHistoryFixture.ts';

const historyFixture = (count = 9) => sharedHistoryFixture(count);

const upgradeHeaders = {
  connection: 'Upgrade',
  upgrade: 'websocket',
  'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
  'sec-websocket-version': '13',
};

const malformedLimits = [
  '0',
  '101',
  '-0',
  '-1',
  '+1',
  '1.0',
  '1.5',
  '1e1',
  'no',
  '1e0',
  '0x10',
  'Infinity',
  'NaN',
  'null',
  'true',
  '',
  ' ',
  '\t1',
  '1\n',
  '1,2',
  '١',
  '１',
  '9007199254740992',
  '9'.repeat(256),
];

const malformedQueries = [
  ...malformedLimits.map((value) => `history_limit=${encodeURIComponent(value)}`),
  'history_limit=1&history_limit=1',
  'history_limit=1&history_limit=2',
  'history_limit[]=1',
  'history_limit[x]=1',
  'history_limit=1&unexpected=1',
];

test.each(malformedQueries)(
  '929 rejects malformed history queries with and without a WS upgrade: %s',
  async (query) => {
    const { app, id, url } = await historyFixture();
    const http = await app.inject(`${url}?${query}`);
    expect(http.statusCode, http.body).toBe(422);
    for (const headers of [undefined, upgradeHeaders]) {
      const response = await app.inject({
        url: `/api/ui/events?session_id=${id}&${query}`,
        headers,
      });
      expect(response.statusCode, response.body).toBe(422);
    }
  },
);

test.each([
  '-1',
  '+1',
  '1.0',
  '1e0',
  '0x1',
  '0.5',
  '1e1',
  'no',
  '126',
  'Infinity',
  'NaN',
  '',
  ' ',
  '1\n',
  'null',
  '9007199254740992',
  '10',
])('929 rejects malformed/out-of-range HTTP before: %j', async (before) => {
  const { app, url } = await historyFixture();
  const response = await app.inject(`${url}?history_limit=1&before=${encodeURIComponent(before)}`);

  expect(response.statusCode, response.body).toBe(422);
});

test.each([
  'history_limit=1&before=1&before=1',
  'history_limit=50&before=1&before=2',
  'history_limit=1&before[]=1',
  'history_limit=1&before[x]=1',
])('929 rejects structured and duplicate cursors: %s', async (query) => {
  const { app, url } = await historyFixture();

  expect((await app.inject(`${url}?${query}`)).statusCode).toBe(422);
});

test.each([
  'before=0',
  'before=-1',
  'history_limit=1&before=0',
  'history_limit=1&before=1&before=2',
])('929 WS rejects unsupported before cursors for an existing session: %s', async (query) => {
  const { app, id } = await historyFixture();
  const response = await app.inject({
    url: `/api/ui/events?session_id=${id}&${query}`,
    headers: upgradeHeaders,
  });

  expect(response.statusCode, response.body).toBe(422);
});

test.each(['', 'session_id=', 'session_id=missing', 'session_id[]=x', 'session_id=x&before=0'])(
  '929 rejects malformed/unknown WS sessions and unsupported cursors: %s',
  async (query) => {
    const { app } = await historyFixture();
    const response = await app.inject(`/api/ui/events?${query}`);

    expect([404, 422], response.body).toContain(response.statusCode);
  },
);

test.each([false, true])(
  '929 rejects duplicate session IDs before database access (upgrade=%s)',
  async (upgrade) => {
    const { app, id, services } = await historyFixture();
    const report = vi.spyOn(services.diagnostics, 'reportError');
    const lookup = vi.spyOn(services.sessions, 'get');
    const response = await app.inject({
      url: `/api/ui/events?session_id=${id}&session_id=${id}&history_limit=1`,
      headers: upgrade ? upgradeHeaders : undefined,
    });
    const evidence = JSON.stringify({
      body: response.body,
      diagnostics: report.mock.calls.map(([error]) => error.message),
    });

    expect(response.statusCode, evidence).toBe(422);
    expect(lookup).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  },
);

test('929 every small page boundary keeps exact messages, tool references and live baselines', async () => {
  const { app, url, raw } = await historyFixture(0);
  const messages: Array<Message> = [
    { role: 'user', content: 'First prompt' },
    {
      role: 'assistant',
      content: [
        { type: 'toolCall', id: 'first', name: 'bash', arguments: { command: 'pwd' } },
        { type: 'toolCall', id: 'parallel', name: 'read', arguments: { path: '/tmp/file' } },
      ],
    },
    { role: 'toolResult', toolCallId: 'first', content: [{ type: 'text', text: '/tmp' }] },
    { role: 'toolResult', toolCallId: 'parallel', content: [{ type: 'text', text: 'contents' }] },
    { role: 'assistant', content: 'First reply' },
    { role: 'user', content: 'Second prompt' },
    {
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'second', name: 'bash', arguments: {} }],
    },
    { role: 'toolResult', toolCallId: 'second', content: [{ type: 'text', text: 'second' }] },
    { role: 'assistant', content: 'Second reply' },
  ];
  raw.view = hydrate(newView(), messages);
  for (const id of ['running', 'preparing', 'partial']) {
    raw.view.tools[id] = {
      id,
      name: 'bash',
      args: 'baseline',
      result: null,
      status: id === 'partial' ? 'done' : id === 'running' ? 'running' : 'preparing',
      error: false,
    };
    raw.view.tool_order.push(id);
  }
  raw.view.partial.blocks[3] = { type: 'tool_call', content: 'partial' };
  const encoded = JSON.stringify(raw);
  const full = (await app.inject(url)).json<Snapshot>();

  const boundaries = [1, 2, 3, 50, 100].flatMap((limit) =>
    Array.from({ length: messages.length + 1 }, (_, before) => ({ limit, before })),
  );

  for (const { limit, before } of boundaries) {
    const response = await app.inject(`${url}?history_limit=${limit}&before=${before}`);
    expect(response.statusCode).toBe(200);
    const page = response.json<Snapshot>();
    const start = Math.max(0, before - limit);
    const included = new Set([
      'running',
      'preparing',
      'partial',
      ...referencedTools(messages.slice(start, before)),
    ]);
    expect(page.history).toEqual({ start, end: before, total: messages.length });
    expect(page.view.messages).toEqual(full.view.messages.slice(start, before));
    expect(Object.keys(page.view.tools ?? {}).sort()).toEqual([...included].sort());
    expect(page.view.tool_order).toEqual(raw.view.tool_order.filter((id) => included.has(id)));
    expect(parseSessionEvent(JSON.stringify({ ...page, type: 'snapshot' }), 'unused')).toEqual({
      ...page,
      type: 'snapshot',
    });
  }
  expect(JSON.stringify(raw)).toBe(encoded);
});

function referencedTools(messages: Array<Message>): Array<string> {
  return messages.flatMap((message) => {
    if (!Array.isArray(message.content)) return [];

    return message.content.flatMap((block) => (block.type === 'toolCall' ? [block.id] : []));
  });
}

function snapshotFrame(
  event: SnapshotEvent,
): asserts event is Extract<SnapshotEvent, { type: 'snapshot' }> {
  expect(event.type).toBe('snapshot');
  if (event.type !== 'snapshot') throw new Error('Expected snapshot');
}

test.each(['resync', 'snapshot', 'gap', 'missingChange'] as const)(
  '929 %s recovery reads the current tail then applies the next real producer delta exactly once',
  async (mode) => {
    const fixture = await historyFixture();
    const { sessions, id, raw, reads } = fixture;
    let listener: SessionListener = () => {};
    const dispose = vi.fn();
    vi.spyOn(sessions, 'subscribe').mockImplementation((_id, callback) => {
      listener = callback;
      return dispose;
    });
    const { socket, first } = await openEvents(fixture, 2);
    const initial = await first;
    snapshotFrame(initial);
    expect(initial.history).toEqual({ start: 7, end: 9, total: 9 });
    const streaming = new SessionStreaming();
    raw.sequence = 12;
    raw.view = {
      ...raw.view,
      messages: [...raw.view.messages, { role: 'user', content: 'new' }],
    };
    streaming.capture(id, 12, { type: 'snapshot', snapshot: raw }, { view: raw.view, queued: [] });
    reads.mockClear();
    const recovered = nextFrame(socket, id);
    await listener({
      sessionId: id,
      sequence: mode === 'missingChange' ? 1 : 4,
      update:
        mode === 'snapshot'
          ? { type: 'snapshot', snapshot: raw }
          : { type: mode === 'resync' ? 'resync' : 'view_changed' },
      ...(mode === 'gap' ? { change: { fields: { title: 'stale gap payload' } } } : {}),
    });
    const recovery = await recovered;
    snapshotFrame(recovery);
    expect(recovery).toMatchObject({ sequence: 12, history: { start: 8, end: 10, total: 10 } });
    expect(recovery.view.messages).toEqual(raw.view.messages.slice(-2));
    for (const sequence of [1, 4, 11, 12])
      await listener({ sessionId: id, sequence, update: { type: 'resync' } });
    expect(reads).toHaveBeenCalledOnce();
    const event = {
      type: 'message_end' as const,
      message: { role: 'assistant', content: 'next' },
    };
    raw.view = { ...raw.view, messages: [...raw.view.messages, event.message] };
    raw.sequence = 13;
    const change = streaming.capture(
      id,
      13,
      { type: 'event', event },
      { view: raw.view, queued: [] },
    );
    const pending = nextFrame(socket, id);
    await listener({ sessionId: id, sequence: 13, update: { type: 'event', event }, change });
    const frame = await pending;
    expect(sequenceAction(recovery.sequence, frame)).toBe('apply');
    if (frame.type !== 'change') throw new Error('Expected change');
    const applied = applySessionChange(recovery, frame);
    expect(applied.history).toEqual({ start: 8, end: 11, total: 11 });
    expect(applied.view.messages).toEqual(raw.view.messages.slice(8));
    expect(reads).toHaveBeenCalledOnce();
  },
);

test('929 real notification queue overflow recovers a bounded current tail', async () => {
  const fixture = await historyFixture();
  const { sessions, id, raw } = fixture;
  const report = vi.fn();
  const notifications = new SessionNotifications(report, () => ({
    change: { fields: { title: 'live' } },
  }));
  vi.spyOn(sessions, 'subscribe').mockImplementation(notifications.subscribe);
  const { socket, first } = await openEvents(fixture, 2);
  try {
    snapshotFrame(await first);
    raw.sequence = 150;
    raw.view.messages = [...raw.view.messages, { role: 'user', content: 'latest' }];
    const recovered = nextFrame(socket, id);
    for (let index = 0; index < 150; index++) notifications.publish(id, { type: 'view_changed' });
    const frame = await recovered;
    snapshotFrame(frame);
    expect(frame).toMatchObject({ sequence: 150, history: { start: 8, end: 10, total: 10 } });
    expect(frame.view.messages).toEqual(raw.view.messages.slice(-2));
    expect(report).not.toHaveBeenCalled();
  } finally {
    notifications.close();
  }
});

test('929 oversized individual value sends a read error while HTTP remains compatible', async () => {
  const fixture = await historyFixture(1);
  fixture.raw.view.messages[0] = {
    role: 'assistant',
    content: Array.from({ length: 360 }, () => ({ type: 'text', text: 'x'.repeat(24_000) })),
  };
  const snapshot = createSnapshots(fixture.sessions).get(fixture.id, { history_limit: '1' });
  const sent: Array<string> = [];
  const socket: LiveSocket = {
    readyState: 1,
    bufferedAmount: 0,
    send: (data, callback) => {
      sent.push(data);
      callback();
    },
    close: vi.fn(),
    terminate: vi.fn(),
  };
  await sendSnapshot(socket, { ...snapshot, type: 'snapshot', session_id: fixture.id });
  expect(JSON.parse(sent[0]!)).toEqual({
    type: 'error',
    sequence: snapshot.sequence,
    session_id: fixture.id,
    error: 'A conversation value exceeds the 8 MiB WebSocket limit.',
  });
  const response = await fixture.app.inject(`${fixture.url}?history_limit=1`);
  expect(response.statusCode).toBe(200);
  expect(response.json<Snapshot>()).toEqual(snapshot);
  expect(socket.terminate).not.toHaveBeenCalled();
});
