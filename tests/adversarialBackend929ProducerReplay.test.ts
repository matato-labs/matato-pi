import { expect, test, vi } from 'vitest';

import { applyEvent, hydrate, newView } from '../src/domain/sessions/state.ts';
import { SessionStreaming } from '../src/domain/sessions/streaming.ts';
import type { Message, PiEvent, RuntimeStart, SessionView } from '../src/domain/sessions/index.ts';
import { sessionHistory } from '../src/server/api/sessionHistory.ts';
import type { Snapshot } from '../src/shared/apiTypes.ts';
import { applySessionChange, sequenceAction } from '../src/shared/sessionProtocol.ts';
import { parseSessionEvent } from '../src/shared/sessionValidation.ts';
import { apiFixture } from './apiFixture.ts';
import { nextFrame, openEvents } from './backendHistoryFixture.ts';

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

const replayCases = [1, 2, 3].flatMap((limit) =>
  Array.from({ length: events.length + 1 }, (_, join) => ({ limit, join })),
);

test.each(replayCases)(
  '929 normal reducer/producer replay with limit $limit joining at event $join',
  ({ limit, join }) => {
    const streaming = new SessionStreaming();
    let view = initialView();
    streaming.capture(
      '929',
      0,
      { type: 'snapshot', snapshot: { sequence: 0, view } },
      { view, queued: [] },
    );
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
      expectTail(current, expected, [...included]);
      expect(current.history?.start).toBe(start);
      expect(
        parseSessionEvent(JSON.stringify({ ...current, type: 'snapshot' }), '929'),
      ).not.toBeNull();
      expect(current.view.tools?.archived).toBeUndefined();
    }
  },
);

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
  const { socket, first } = await openEvents(
    { app: fixture.app, id: session.id },
    historyLimit || undefined,
  );
  const initial = await first;
  if (initial.type !== 'snapshot') throw new Error('Expected initial snapshot');

  return { ...fixture, id: session.id, runtime, socket, initial };
}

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

function expectTail(
  current: Snapshot,
  expected: Snapshot['view'],
  toolIds = Object.keys(current.view.tools ?? {}),
): void {
  const included = new Set(toolIds);
  const start = current.history!.start;

  expect(current.view).toEqual({
    ...expected,
    messages: expected.messages.slice(start),
    tools: Object.fromEntries(
      Object.entries(expected.tools ?? {}).filter(([id]) => included.has(id)),
    ),
    tool_order: expected.tool_order?.filter((id) => included.has(id)),
  });
  expect(current.history).toEqual({
    start,
    end: expected.messages.length,
    total: expected.messages.length,
  });
}

test.each(
  [0, 1, 2].flatMap((limit) => [false, true].map((streamedCall) => ({ limit, streamedCall }))),
)(
  '929 completed ID reuse restores authoritative order (limit $limit, streamed $streamedCall)',
  async ({ limit, streamedCall }) => {
    const { id, runtime, socket, initial, sessions } = await runtimeFixture(limit);
    let current: Snapshot = initial;
    const read = sessions.snapshot;
    const reads = vi.spyOn(sessions, 'snapshot');
    // Complete another call first, so reactivation must restore the old ID before it.
    for (const event of events) {
      const pending = nextFrame(socket, id);
      runtime.onEvent(event);
      const frame = await pending;
      if (frame.type !== 'change') throw new Error('Expected incremental producer frame');
      expect(sequenceAction(current.sequence, frame)).toBe('apply');
      current = applySessionChange(current, frame);
      const expected = sessions.displayView(id, read(id).view);
      expect(current.history?.start).toBe(initial.history!.start);
      expectTail(
        current,
        expected,
        Object.keys(expected.tools).filter((key) => !limit || key !== 'archived'),
      );
    }
    expect(reads).not.toHaveBeenCalled();
    reads.mockRestore();
    if (limit) expect(current.view.tools?.archived).toBeUndefined();
    let snapshots = 0;
    for (const event of reusedCallEvents(streamedCall)) {
      const pending = nextFrame(socket, id);
      runtime.onEvent(event);
      const frame = await pending;
      expect(sequenceAction(current.sequence, frame)).toBe('apply');
      if (frame.type === 'snapshot') {
        snapshots++;
        const full = sessions.snapshot(id);
        const page = sessionHistory(full.view, { history_limit: String(limit || 50) });
        expect(frame.view).toEqual(sessions.displayView(id, page.view));
        expect(frame.history).toEqual(page.history);
        expect(frame.view.tool_order?.[0]).toBe('archived');
        current = frame;
      } else {
        if (frame.type !== 'change') throw new Error('Expected producer change');
        current = applySessionChange(current, frame);
      }
      expectTail(current, sessions.displayView(id, sessions.snapshot(id).view));
    }
    expect(snapshots).toBe(1);
    expect(current.view.tools?.archived).toMatchObject({
      status: 'done',
      result: { content: [{ type: 'text', text: 'new result' }] },
    });
  },
);
