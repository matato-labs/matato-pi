// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { SessionNotifications } from '../src/domain/sessions/notifications.ts';
import { applyEvent, hydrate, newView } from '../src/domain/sessions/state.ts';
import { SessionStreaming } from '../src/domain/sessions/streaming.ts';
import type {
  PiEvent,
  SessionNotification,
  SessionUpdate,
  SessionView,
} from '../src/domain/sessions/types.ts';
import type { Snapshot } from '../src/shared/apiTypes.ts';
import { applySessionChange, sequenceAction } from '../src/shared/sessionProtocol.ts';
import { parseSessionEvent } from '../src/shared/sessionValidation.ts';
import { useSession } from '../src/ui/hooks/useSession.ts';
import { socketReads, session, sessionView, TestSocket } from './uiFixtures.ts';

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

function baseline(sequence = 0): Snapshot {
  return { sequence, view: sessionView({ partial: { blocks: {} } }), metadata: session };
}

function textEvent(delta: string): PiEvent {
  return {
    type: 'message_update',
    assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta },
  };
}

beforeEach(() => {
  TestSocket.instances = [];
  vi.stubGlobal('WebSocket', TestSocket);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test.each([
  { type: 'event', event: textEvent(' next') },
  {
    type: 'event',
    event: {
      type: 'message_update',
      assistantMessageEvent: { type: 'thinking_delta', contentIndex: 1, delta: 'reason' },
    },
  },
  {
    type: 'event',
    event: { type: 'tool_execution_start', toolCallId: 'call', toolName: 'bash' },
  },
  { type: 'view_changed' },
  {
    type: 'hint',
    event: {
      type: 'extension_ui_request',
      id: 'status',
      method: 'setStatus',
      statusKey: 'job',
      statusText: 'Busy',
    },
  },
  {
    type: 'hint',
    event: {
      type: 'extension_ui_request',
      id: 'widget',
      method: 'setWidget',
      widgetKey: 'job',
      widgetLines: ['Busy'],
    },
  },
] satisfies Array<SessionUpdate>)(
  'subsequent $type / $event.method updates never traverse unchanged history',
  (update) => {
    const streaming = new SessionStreaming();
    let view = hydrate(
      newView(),
      Array.from({ length: 500 }, () => ({
        role: 'assistant',
        content: 'old history '.repeat(100),
      })),
    );
    streaming.capture(
      'chat',
      0,
      { type: 'snapshot', snapshot: { sequence: 0, view } },
      { view, queued: [] },
    );
    const history = view.messages;
    const map = vi.spyOn(history, 'map');

    if (update.type === 'event') view = applyEvent(view, update.event);
    const change = streaming.capture('chat', 1, update, { view, queued: ['next prompt'] });

    expect(change).toBeDefined();
    expect(change?.messages).toBeUndefined();
    expect(JSON.stringify(change)).not.toContain('old history');
    expect(view.messages).toBe(history);
    expect(
      map,
      'Incremental updates must not convert or clone old messages',
    ).not.toHaveBeenCalled();
  },
);

test('normal notification delivery never reads, clones or serializes old message content, including finalization', async () => {
  let historyReads = 0;
  const historical = {
    role: 'assistant',
    get content() {
      historyReads++;

      return 'Do not read old content';
    },
  };
  let view: SessionView = { ...newView(), messages: [historical] };
  const streaming = new SessionStreaming();
  streaming.capture(
    'chat',
    0,
    { type: 'snapshot', snapshot: { sequence: 0, view } },
    { view, queued: [] },
  );
  const received: Array<SessionNotification> = [];
  const notifications = new SessionNotifications(vi.fn(), (id, sequence, update) => ({
    change: streaming.capture(id, sequence, update, { view, queued: [] }),
  }));
  notifications.subscribe('chat', (notification) => {
    received.push(notification);
  });
  const events: Array<PiEvent> = [
    textEvent('Live'),
    {
      type: 'message_update',
      assistantMessageEvent: { type: 'thinking_delta', contentIndex: 1, delta: 'Reason' },
    },
    { type: 'tool_execution_start', toolCallId: 'call', toolName: 'bash' },
    {
      type: 'tool_execution_update',
      toolCallId: 'call',
      partialResult: { content: [{ type: 'text', text: 'output' }] },
    },
    { type: 'message_end', message: { role: 'assistant', content: 'Final' } },
    { type: 'agent_settled' },
  ];

  for (const event of events) {
    view = applyEvent(view, event);
    notifications.publish('chat', { type: 'event', event });
  }
  await waitFor(() => expect(received).toHaveLength(events.length));

  expect(historyReads, 'Cloning or serializing old content invokes its getter').toBe(0);
  expect(received.flatMap((notification) => notification.change?.messages ?? [])).toEqual([
    { role: 'assistant', content: 'Final' },
  ]);
  expect(JSON.stringify(received)).not.toContain('Do not read old content');
  notifications.close();
});

test('delayed notifications preserve text, thinking, tool updates and two finalizations for independent clients', async () => {
  const streaming = new SessionStreaming();
  let view = hydrate(newView(), [{ role: 'user', content: 'Historical question' }]);
  streaming.capture(
    'chat',
    0,
    { type: 'snapshot', snapshot: { sequence: 0, view } },
    { view, queued: [] },
  );
  let first: Snapshot = { sequence: 0, view: streaming.view('chat', view) };
  let second: Snapshot = structuredClone(first);
  const firstFrames: Array<SessionNotification> = [];
  const secondFrames: Array<SessionNotification> = [];
  const gate = deferred<void>();
  const report = vi.fn();
  const notifications = new SessionNotifications(report, (id, sequence, update) => ({
    change: streaming.capture(id, sequence, update, { view, queued: [] }),
  }));
  const apply = (current: Snapshot, notification: SessionNotification) => {
    const event = parseSessionEvent(
      JSON.stringify({
        type: 'change',
        sequence: notification.sequence,
        change: notification.change,
      }),
      'chat',
    );
    if (event?.type !== 'change') throw new Error('Expected incremental frame');
    expect(sequenceAction(current.sequence, event)).toBe('apply');

    return applySessionChange(current, event);
  };
  notifications.subscribe('chat', async (notification) => {
    await gate.promise;
    firstFrames.push(notification);
    first = apply(first, notification);
    // A subscriber must not change another subscriber's pending notification.
    notification.change!.fields = { title: 'Only first client' };
  });
  notifications.subscribe('chat', (notification) => {
    secondFrames.push(notification);
    second = apply(second, notification);
  });
  const events: Array<PiEvent> = [
    { type: 'agent_start' },
    { type: 'message_start', message: { role: 'assistant' } },
    textEvent('Hello 界'),
    {
      type: 'message_update',
      assistantMessageEvent: { type: 'thinking_delta', contentIndex: 1, delta: 'Reason' },
    },
    {
      type: 'message_update',
      assistantMessageEvent: {
        type: 'toolcall_start',
        contentIndex: 2,
        id: 'call',
        toolName: 'bash',
      },
    },
    {
      type: 'message_update',
      assistantMessageEvent: {
        type: 'toolcall_delta',
        contentIndex: 2,
        delta: '{"command":"pwd"}',
      },
    },
    {
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Hello 界' },
          { type: 'toolCall', id: 'call', name: 'bash', arguments: { command: 'pwd' } },
        ],
      },
    },
    { type: 'tool_execution_start', toolCallId: 'call', toolName: 'bash' },
    {
      type: 'tool_execution_update',
      toolCallId: 'call',
      partialResult: { content: [{ type: 'text', text: '/tmp' }] },
    },
    {
      type: 'tool_execution_update',
      toolCallId: 'call',
      partialResult: { content: [{ type: 'text', text: '/tmp/work' }] },
    },
    {
      type: 'tool_execution_end',
      toolCallId: 'call',
      result: { content: [{ type: 'text', text: '/tmp/work' }] },
      isError: true,
    },
    { type: 'message_start', message: { role: 'assistant' } },
    textEvent('Done'),
    { type: 'message_end', message: { role: 'assistant', content: 'Done' } },
    { type: 'agent_settled' },
  ];

  for (const event of events) {
    view = applyEvent(view, event, 100);
    notifications.publish('chat', { type: 'event', event });
  }
  await waitFor(() => expect(secondFrames).toHaveLength(events.length));
  expect(firstFrames).toHaveLength(0);
  expect(second.view).toEqual(streaming.view('chat', view));
  gate.resolve();
  await waitFor(() => expect(firstFrames).toHaveLength(events.length));

  expect(first).toEqual(second);
  expect(first.view.messages).toHaveLength(3);
  expect(first.view.partial?.blocks).toEqual({});
  expect(first.view.tools?.call?.result?.content[0]?.text).toBe('/tmp/work');
  expect(report).not.toHaveBeenCalled();
  notifications.close();
});

test('a blocked subscriber gets bounded resync without delaying a fast subscriber', async () => {
  const gate = deferred<void>();
  const slow: Array<SessionNotification> = [];
  const fast: Array<SessionNotification> = [];
  const notifications = new SessionNotifications(vi.fn(), () => ({
    change: { fields: { title: 'progress' } },
  }));
  notifications.subscribe('chat', async (notification) => {
    slow.push(notification);
    await gate.promise;
  });
  notifications.subscribe('chat', (notification) => {
    fast.push(notification);
  });

  for (let index = 0; index < 150; index++) {
    notifications.publish('chat', { type: 'view_changed' });
    // Let the fast subscriber drain while the first remains blocked.
    await Promise.resolve();
    await Promise.resolve();
  }
  await waitFor(() => expect(fast).toHaveLength(150));
  expect(slow).toHaveLength(1);
  gate.resolve();
  await waitFor(() => expect(slow.at(-1)?.sequence).toBe(150));
  expect(slow.some((notification) => notification.update.type === 'resync')).toBe(true);
  expect(slow.length).toBeLessThan(130);
  expect(fast.every((notification, index) => notification.sequence === index + 1)).toBe(true);
  notifications.close();
});

test('one incremental frame preserves dialogs, hints, queues, commands, metadata and errors atomically', async () => {
  const initial = baseline();
  const reads = vi.spyOn(socketReads, 'snapshot').mockResolvedValue(initial);
  const { result } = renderHook(() => useSession('chat'));
  await waitFor(() => expect(result.current.snapshot?.sequence).toBe(0));
  const fields = {
    status: 'waiting_for_input' as const,
    dialog: { id: 'ask', method: 'confirm' as const, title: 'Continue?' },
    title: 'New title',
    editor_text: { id: '1:draft', text: 'Draft' },
    notices: [{ message: 'Working' }],
    queue: { steering: ['steer'], followUp: ['durable'] },
    commands: [
      {
        name: 'review',
        source: 'extension',
        sourceInfo: { path: '/extension.ts', scope: 'local' },
      },
    ],
    commands_error: 'Some commands unavailable',
    error: 'Recoverable error',
    model: { id: 'new', provider: 'fixture' },
    thinking_level: 'high' as const,
  };
  act(() =>
    TestSocket.instances[0]!.emit({
      type: 'change',
      sequence: 1,
      change: { fields },
      metadata: { ...session, name: 'Renamed', unread_turn_ids: ['turn'] },
    }),
  );

  expect(result.current.snapshot?.view).toMatchObject(fields);
  expect(result.current.snapshot?.metadata).toMatchObject({
    name: 'Renamed',
    unread_turn_ids: ['turn'],
  });
  expect(result.current.snapshot?.view.messages).toEqual(initial.view.messages);
  act(() =>
    TestSocket.instances[0]!.emit({
      type: 'change',
      sequence: 2,
      change: {
        fields: {
          dialog: null,
          error: null,
          commands_error: null,
          queue: { steering: [], followUp: [] },
        },
      },
    }),
  );
  expect(result.current.snapshot?.view.dialog).toBeNull();
  expect(result.current.snapshot?.view.error).toBeNull();
  expect(reads).toHaveBeenCalledOnce();
});

test('reconnect rejects old socket snapshots and accepts a current baseline', async () => {
  const oldRead = deferred<Snapshot>();
  const newRead = deferred<Snapshot>();
  const reads = vi
    .spyOn(socketReads, 'snapshot')
    .mockResolvedValueOnce(baseline())
    .mockReturnValueOnce(oldRead.promise)
    .mockReturnValue(newRead.promise);
  const { result } = renderHook(() => useSession('chat'));
  await waitFor(() => expect(result.current.snapshot?.sequence).toBe(0));
  const oldSocket = TestSocket.instances[0]!;
  act(() => {
    void result.current.refresh();
  });
  vi.useFakeTimers();
  act(() => oldSocket.onclose?.());
  act(() => vi.advanceTimersByTime(1000));
  const newSocket = TestSocket.instances[1]!;
  act(() => {
    newSocket.onopen?.();
    oldSocket.emit({
      type: 'snapshot',
      sequence: 99,
      view: sessionView({ title: 'Obsolete socket' }),
    });
  });
  await act(async () =>
    oldRead.resolve({ ...baseline(90), view: sessionView({ title: 'Obsolete HTTP' }) }),
  );
  await act(async () =>
    newRead.resolve({
      sequence: 11,
      view: sessionView({ partial: { blocks: { 0: { type: 'text', content: 'Baseline new' } } } }),
    }),
  );

  expect(result.current.snapshot?.sequence).toBe(11);
  expect(result.current.snapshot?.view.partial?.blocks[0]?.content).toBe('Baseline new');
  expect(result.current.snapshot?.view.title).not.toBe('Obsolete HTTP');
  expect(reads).toHaveBeenCalledTimes(3);
});

test('out-of-order and duplicate frames require a current socket baseline without rolling back state', async () => {
  const recovery = deferred<Snapshot>();
  const reads = vi
    .spyOn(socketReads, 'snapshot')
    .mockResolvedValueOnce(baseline())
    .mockReturnValue(recovery.promise);
  const { result } = renderHook(() => useSession('chat'));
  await waitFor(() => expect(result.current.snapshot?.sequence).toBe(0));
  const socket = TestSocket.instances[0]!;
  act(() => {
    socket.emit({
      type: 'change',
      sequence: 3,
      change: { messages: [{ role: 'assistant', content: 'Third' }] },
    });
    socket.emit({
      type: 'change',
      sequence: 2,
      change: { messages: [{ role: 'assistant', content: 'Second' }] },
    });
    socket.emit({
      type: 'change',
      sequence: 2,
      change: { messages: [{ role: 'assistant', content: 'Duplicate' }] },
    });
  });
  await act(async () =>
    recovery.resolve({
      ...baseline(3),
      view: sessionView({
        messages: [
          { role: 'assistant', content: 'Second' },
          { role: 'assistant', content: 'Third' },
        ],
      }),
    }),
  );

  expect(result.current.snapshot?.sequence).toBe(3);
  expect(
    result.current.snapshot?.view.messages.slice(-2).map((message) => message.content),
  ).toEqual(['Second', 'Third']);
  expect(reads).toHaveBeenCalledTimes(2);
  act(() => socket.emit({ type: 'snapshot', sequence: 1, view: sessionView({ title: 'Stale' }) }));
  expect(result.current.snapshot?.sequence).toBe(3);
});

test('malformed live frames do not mutate state and recover on the socket', async () => {
  const recovery = deferred<Snapshot>();
  const reads = vi
    .spyOn(socketReads, 'snapshot')
    .mockResolvedValueOnce(baseline())
    .mockReturnValue(recovery.promise);
  const { result } = renderHook(() => useSession('chat'));
  await waitFor(() => expect(result.current.snapshot?.sequence).toBe(0));
  const original = result.current.snapshot;
  const malformed = [
    'not JSON',
    JSON.stringify({ type: 'change', sequence: 1, change: { fields: { messages: [] } } }),
    '{"type":"change","sequence":1,"change":{"tools":{"__proto__":{"argsDelta":"bad"}}}}',
    JSON.stringify({
      type: 'change',
      sequence: 1,
      change: { partial: { blocks: { 0: { type: 'text', delta: 'no baseline' } } } },
    }),
    JSON.stringify({
      type: 'change',
      sequence: 1,
      change: { tools: { absent: { resultDelta: 'no baseline' } } },
    }),
  ];
  act(() => {
    for (const data of malformed)
      TestSocket.instances[0]!.onmessage?.(new MessageEvent('message', { data }));
  });
  expect(result.current.snapshot).toBe(original);
  expect(result.current.error).toContain('Could not read a live update');
  await act(async () =>
    recovery.resolve({ ...baseline(1), view: sessionView({ title: 'Recovered' }) }),
  );
  expect(result.current.snapshot?.view.title).toBe('Recovered');
  expect(result.current.error).toBe('');
  expect(reads).toHaveBeenCalledTimes(2);
});

test.each([
  { model: { id: 'model', provider: 'fixture', name: { bad: 'not renderable' } } },
  { available_models: [null] },
  { model: { id: 'model', provider: 'fixture', thinking_levels: ['not-a-level'] } },
])('rejects malformed nested model fields at the live trust boundary: %j', (fields) => {
  expect(() =>
    parseSessionEvent(JSON.stringify({ type: 'change', sequence: 1, change: { fields } }), 'chat'),
  ).toThrow();
});

test('a cross-session frame cannot alter the current conversation', () => {
  expect(
    parseSessionEvent(
      JSON.stringify({
        type: 'change',
        session_id: 'other',
        sequence: 1,
        change: { fields: { title: 'Wrong session' } },
      }),
      'chat',
    ),
  ).toBeNull();
});
