import type { RawData, WebSocket } from 'ws';
import { expect, test, vi } from 'vitest';

import { applyEvent, hydrate, newView } from '../src/domain/sessions/state.ts';
import { SessionStreaming } from '../src/domain/sessions/streaming.ts';
import type { Message, PiEvent, RuntimeStart, SessionView } from '../src/domain/sessions/index.ts';
import { sessionHistory } from '../src/server/api/sessionHistory.ts';
import type { Snapshot, SnapshotEvent } from '../src/shared/apiTypes.ts';
import { applySessionChange, sequenceAction } from '../src/shared/sessionProtocol.ts';
import { parseSessionEvent } from '../src/shared/sessionValidation.ts';
import { apiFixture } from './apiFixture.ts';

const events: Array<PiEvent> = [
  { type: 'agent_start' },
  { type: 'message_start', message: { role: 'assistant' } },
  {
    type: 'message_update',
    assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Live 界' },
  },
  {
    type: 'message_update',
    assistantMessageEvent: { type: 'thinking_delta', contentIndex: 1, delta: 'Reason' },
  },
  {
    type: 'message_update',
    assistantMessageEvent: {
      type: 'toolcall_start',
      contentIndex: 2,
      id: 'live',
      toolName: 'bash',
    },
  },
  {
    type: 'message_update',
    assistantMessageEvent: { type: 'toolcall_delta', contentIndex: 2, delta: '{"command":' },
  },
  {
    type: 'message_update',
    assistantMessageEvent: {
      type: 'toolcall_end',
      contentIndex: 2,
      toolCall: { id: 'live', name: 'bash', arguments: { command: 'pwd' } },
    },
  },
  {
    type: 'message_end',
    message: {
      role: 'assistant',
      content: [
        { type: 'text', text: 'Live 界' },
        { type: 'toolCall', id: 'live', name: 'bash', arguments: { command: 'pwd' } },
      ],
    },
  },
  { type: 'tool_execution_start', toolCallId: 'live', toolName: 'bash', args: { command: 'pwd' } },
  {
    type: 'tool_execution_update',
    toolCallId: 'live',
    partialResult: { content: [{ type: 'text', text: '/tmp' }] },
  },
  {
    type: 'tool_execution_update',
    toolCallId: 'live',
    partialResult: { content: [{ type: 'text', text: '/tmp/work' }] },
  },
  {
    type: 'tool_execution_update',
    toolCallId: 'live',
    partialResult: { content: [{ type: 'text', text: 'replacement' }] },
  },
  {
    type: 'tool_execution_update',
    toolCallId: 'live',
    partialResult: { content: [{ type: 'text', text: '界'.repeat(8100) }] },
  },
  {
    type: 'tool_execution_update',
    toolCallId: 'live',
    partialResult: { content: [{ type: 'text', text: '界'.repeat(8200) }] },
  },
  {
    type: 'tool_execution_end',
    toolCallId: 'live',
    result: { content: [{ type: 'text', text: 'done' }] },
  },
  {
    type: 'message_end',
    message: {
      role: 'toolResult',
      toolCallId: 'live',
      toolName: 'bash',
      content: [{ type: 'text', text: 'done' }],
    },
  },
  { type: 'message_start', message: { role: 'assistant' } },
  {
    type: 'message_update',
    assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Final' },
  },
  { type: 'message_end', message: { role: 'assistant', content: 'Final reply' } },
  { type: 'agent_settled' },
];

function initialView(): SessionView {
  return hydrate(newView(), [
    { role: 'user', content: 'Old request' },
    {
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'archived', name: 'bash', arguments: {} }],
    },
    { role: 'toolResult', toolCallId: 'archived', content: [{ type: 'text', text: 'old result' }] },
    { role: 'assistant', content: 'Old reply' },
    { role: 'user', content: 'Current request' },
  ]);
}

function captureBaseline(streaming: SessionStreaming, view: SessionView): void {
  streaming.capture(
    '929',
    0,
    { type: 'snapshot', snapshot: { sequence: 0, view } },
    { view, queued: [] },
  );
}

const replayCases = [1, 2, 3].flatMap((limit) =>
  Array.from({ length: events.length + 1 }, (_, join) => ({ limit, join })),
);

test.each(replayCases)(
  '929 normal reducer/producer replay with limit $limit joining at event $join',
  ({ limit, join }) => {
    const streaming = new SessionStreaming();
    let view = initialView();
    captureBaseline(streaming, view);
    for (const [index, event] of events.slice(0, join).entries()) {
      view = applyEvent(view, event, index * 10);
      streaming.capture('929', index + 1, { type: 'event', event }, { view, queued: [] });
    }
    const page = sessionHistory(view, { history_limit: String(limit) });
    let current: Snapshot = {
      sequence: join,
      history: page.history,
      view: streaming.view('929', page.view),
    };
    const included = new Set(Object.keys(current.view.tools ?? {}));
    const start = page.history!.start;
    for (let index = join; index < events.length; index++) {
      const event = events[index]!;
      view = applyEvent(view, event, index * 10);
      const change = streaming.capture(
        '929',
        index + 1,
        { type: 'event', event },
        { view, queued: [] },
      );
      const frame = parseSessionEvent(
        JSON.stringify({ type: 'change', sequence: index + 1, change }),
        '929',
      );
      if (frame?.type !== 'change') throw new Error('Missing producer frame');
      expect(sequenceAction(current.sequence, frame)).toBe('apply');
      Object.keys(change?.tools ?? {}).forEach((id) => included.add(id));
      current = applySessionChange(current, frame);
      const expected = streaming.view('929', view);
      expect(current.view).toEqual({
        ...expected,
        messages: expected.messages.slice(start),
        tools: Object.fromEntries(
          Object.entries(expected.tools).filter(([id]) => included.has(id)),
        ),
        tool_order: expected.tool_order.filter((id) => included.has(id)),
      });
      expect(current.history).toEqual({
        start,
        end: view.messages.length,
        total: view.messages.length,
      });
      expect(
        parseSessionEvent(JSON.stringify({ ...current, type: 'snapshot' }), '929'),
      ).not.toBeNull();
      expect(current.view.tools?.archived).toBeUndefined();
    }
  },
);

function nextFrame(socket: WebSocket, id: string): Promise<SnapshotEvent> {
  return new Promise((resolve, reject) => {
    const deadline = setTimeout(
      () => reject(new Error('929 timed out waiting for producer frame')),
      3000,
    );
    socket.once('message', (data: RawData) => {
      clearTimeout(deadline);
      try {
        const frame = parseSessionEvent(data.toString(), id);
        if (!frame) throw new Error('Unexpected session');
        resolve(frame);
      } catch (error) {
        reject(error);
      }
    });
  });
}

async function runtimeFixture(historyLimit = 1) {
  const fixture = await apiFixture();
  const start = vi.spyOn(fixture.pi, 'start');
  const session = await fixture.sessions.createForAgent(
    fixture.services.agents.create({ name: '929 producer' }).id,
  );
  const runtime = start.mock.calls[0]![0] as RuntimeStart;
  const history: Array<Message> = [
    { role: 'user', content: 'Old request' },
    {
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'archived', name: 'bash', arguments: {} }],
    },
  ];
  for (const message of history) runtime.onEvent({ type: 'message_end', message });
  runtime.onEvent({ type: 'tool_execution_start', toolCallId: 'archived', toolName: 'bash' });
  runtime.onEvent({
    type: 'tool_execution_end',
    toolCallId: 'archived',
    result: { content: [{ type: 'text', text: 'base' }] },
  });
  runtime.onEvent({
    type: 'message_end',
    message: {
      role: 'toolResult',
      toolCallId: 'archived',
      content: [{ type: 'text', text: 'base' }],
    },
  });
  runtime.onEvent({
    type: 'message_end',
    message: { role: 'user', content: 'New unrelated request' },
  });
  let first!: Promise<SnapshotEvent>;
  const socket = await fixture.app.injectWS(
    `/api/ui/events?session_id=${session.id}${historyLimit === 0 ? '' : `&history_limit=${historyLimit}`}`,
    {},
    {
      onInit: (client) => {
        first = nextFrame(client, session.id);
      },
    },
  );
  const initial = await first;
  if (initial.type !== 'snapshot') throw new Error('Expected initial snapshot');

  return { ...fixture, id: session.id, runtime, socket, initial };
}

test('929 real runtime and WS producer reproduce a paginated tail without recovery reads', async () => {
  const { app, id, runtime, socket, initial, sessions } = await runtimeFixture();
  const read = sessions.snapshot;
  const reads = vi.spyOn(sessions, 'snapshot');
  let current: Snapshot = initial;
  const start = initial.history!.start;
  try {
    for (const event of events) {
      const pending = nextFrame(socket, id);
      runtime.onEvent(event);
      const frame = await pending;
      if (frame.type !== 'change')
        throw new Error('Normal producer unexpectedly required a snapshot');
      expect(sequenceAction(current.sequence, frame)).toBe('apply');
      current = applySessionChange(current, frame);
      const raw = read(id);
      const expected = sessions.displayView(id, raw.view);
      expect(current.view).toEqual({
        ...expected,
        messages: expected.messages.slice(start),
        tools: Object.fromEntries(
          Object.entries(expected.tools).filter(([key]) => key !== 'archived'),
        ),
        tool_order: expected.tool_order.filter((key) => key !== 'archived'),
      });
      expect(current.history).toEqual({
        start,
        end: raw.view.messages.length,
        total: raw.view.messages.length,
      });
    }
    expect(reads).not.toHaveBeenCalled();
  } finally {
    socket.terminate();
    for (const client of app.websocketServer.clients) client.terminate();
  }
});

function reusedCallEvents(streamedCall: boolean): Array<PiEvent> {
  const call = { id: 'archived', name: 'bash', arguments: { command: 'pwd' } };

  return [
    { type: 'agent_start' },
    { type: 'message_start', message: { role: 'assistant' } },
    ...(streamedCall
      ? ([
          {
            type: 'message_update',
            assistantMessageEvent: {
              type: 'toolcall_start',
              contentIndex: 0,
              id: call.id,
              toolName: call.name,
            },
          },
          {
            type: 'message_update',
            assistantMessageEvent: { type: 'toolcall_end', contentIndex: 0, toolCall: call },
          },
        ] satisfies Array<PiEvent>)
      : []),
    {
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'toolCall', ...call }] },
    },
    {
      type: 'tool_execution_start',
      toolCallId: call.id,
      toolName: call.name,
      args: call.arguments,
    },
    {
      type: 'tool_execution_update',
      toolCallId: call.id,
      partialResult: { content: [{ type: 'text', text: 'new' }] },
    },
    {
      type: 'tool_execution_end',
      toolCallId: call.id,
      result: { content: [{ type: 'text', text: 'new result' }] },
    },
    {
      type: 'message_end',
      message: {
        role: 'toolResult',
        toolCallId: call.id,
        content: [{ type: 'text', text: 'new result' }],
      },
    },
    { type: 'agent_settled' },
  ];
}

function expectChange(
  frame: SnapshotEvent,
): asserts frame is Extract<SnapshotEvent, { type: 'change' }> {
  expect(frame.type).toBe('change');
  if (frame.type !== 'change') throw new Error('Expected incremental producer frame');
}

function expectReusedSnapshot(
  frame: Extract<SnapshotEvent, { type: 'snapshot' }>,
  { id, sessions }: Pick<Awaited<ReturnType<typeof runtimeFixture>>, 'id' | 'sessions'>,
  limit: number,
): void {
  const full = sessions.snapshot(id);
  const page = sessionHistory(full.view, limit ? { history_limit: String(limit) } : {});

  expect(frame.view).toEqual(sessions.displayView(id, page.view));
  expect(frame.history).toEqual(page.history);
  expect(frame.view.tool_order?.[0]).toBe('archived');
}

test.each(
  [0, 1, 2].flatMap((limit) => [false, true].map((streamedCall) => ({ limit, streamedCall }))),
)(
  '929 completed ID reuse restores authoritative order (limit $limit, streamed $streamedCall)',
  async ({ limit, streamedCall }) => {
    const { app, id, runtime, socket, initial, sessions } = await runtimeFixture(limit);
    let current: Snapshot = initial;
    try {
      // Complete another call first, so reactivation must restore the old ID before it.
      for (const event of events) {
        const pending = nextFrame(socket, id);
        runtime.onEvent(event);
        const frame = await pending;
        expectChange(frame);
        current = applySessionChange(current, frame);
      }
      if (limit) expect(current.view.tools?.archived).toBeUndefined();
      let snapshots = 0;
      for (const event of reusedCallEvents(streamedCall)) {
        const pending = nextFrame(socket, id);
        runtime.onEvent(event);
        const frame = await pending;
        expect(sequenceAction(current.sequence, frame)).toBe('apply');
        if (frame.type === 'snapshot') {
          snapshots++;
          expectReusedSnapshot(frame, { id, sessions }, limit);
          current = frame;
        } else {
          if (frame.type !== 'change') throw new Error('Expected producer change');
          current = applySessionChange(current, frame);
        }
        const full = sessions.snapshot(id);
        const expected = sessions.displayView(id, full.view);
        const included = new Set(Object.keys(current.view.tools ?? {}));
        expect(current.view).toEqual({
          ...expected,
          messages: expected.messages.slice(current.history?.start ?? 0),
          tools: Object.fromEntries(
            Object.entries(expected.tools).filter(([key]) => included.has(key)),
          ),
          tool_order: expected.tool_order.filter((key) => included.has(key)),
        });
      }
      expect(snapshots).toBe(1);
      expect(current.view.tools?.archived).toMatchObject({
        status: 'done',
        result: { content: [{ type: 'text', text: 'new result' }] },
      });
    } finally {
      socket.terminate();
      for (const client of app.websocketServer.clients) client.terminate();
    }
  },
);
