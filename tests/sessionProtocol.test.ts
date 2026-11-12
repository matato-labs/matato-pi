import { expect, test } from 'vitest';

import { applyEvent, hydrate, newView } from '../src/domain/sessions/state.ts';
import { SessionStreaming } from '../src/domain/sessions/streaming.ts';
import type { PiEvent } from '../src/domain/sessions/types.ts';
import type { Snapshot } from '../src/shared/apiTypes.ts';
import { applySessionChange } from '../src/shared/sessionProtocol.ts';
import { parseSessionEvent } from '../src/shared/sessionValidation.ts';

function replay(events: Array<PiEvent>) {
  const streaming = new SessionStreaming();
  let view = newView();
  let snapshot: Snapshot = { sequence: 0, view: streaming.view('session', view) };
  streaming.capture(
    'session',
    0,
    { type: 'snapshot', snapshot: { sequence: 0, view } },
    { view, queued: [] },
  );

  events.forEach((event, index) => {
    view = applyEvent(view, event, index * 10);
    const sequence = index + 1;
    const change = streaming.capture(
      'session',
      sequence,
      { type: 'event', event },
      { view, queued: [] },
    );
    const wire = parseSessionEvent(
      JSON.stringify({ type: 'change', session_id: 'session', sequence, change }),
      'session',
    );

    if (wire?.type !== 'change') throw new Error('Expected a change');

    expect(wire.change).not.toHaveProperty('tools');
    expect(wire.change).not.toHaveProperty('toolOrder');
    expect(Object.values(wire.change.partial?.blocks ?? {})).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'tool_call' })]),
    );
    snapshot = applySessionChange(snapshot, wire);
    expect(snapshot.view).toEqual(streaming.view('session', view));
  });

  return snapshot;
}

test('token usage updates survive live validation and reject invalid counts', () => {
  const snapshot = replay([
    {
      type: 'message_end',
      message: {
        role: 'assistant',
        usage: { input: 100, output: 20, cacheRead: 50 },
      },
    },
  ]);

  expect(snapshot.view.token_usage).toEqual({
    total_tokens: 170,
    context_tokens: 170,
    context_limit: null,
    rotation_limit: null,
  });

  for (const invalid of [-1, '100', null]) {
    const update = {
      type: 'change',
      sequence: 1,
      change: {
        fields: {
          token_usage: { ...snapshot.view.token_usage, total_tokens: invalid },
        },
      },
    };

    expect(() => parseSessionEvent(JSON.stringify(update), 'session')).toThrow(
      'Invalid live update',
    );
  }
});

test('deltas retain displayed text and thinking without sending tool data or backend timing', () => {
  const snapshot = replay([
    { type: 'agent_start' },
    {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: '界'.repeat(8_100) },
    },
    {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'suffix beyond cap' },
    },
    {
      type: 'message_update',
      assistantMessageEvent: { type: 'thinking_delta', contentIndex: 1, delta: 'First' },
    },
    {
      type: 'message_update',
      assistantMessageEvent: { type: 'thinking_delta', contentIndex: 1, delta: ' second' },
    },
    {
      type: 'message_update',
      assistantMessageEvent: { type: 'thinking_end', contentIndex: 1, content: 'Replacement' },
    },
    {
      type: 'message_update',
      assistantMessageEvent: {
        type: 'toolcall_start',
        contentIndex: 2,
        id: 'tool',
        toolName: 'bash',
      },
    },
    {
      type: 'message_update',
      assistantMessageEvent: { type: 'toolcall_delta', contentIndex: 2, delta: 'x'.repeat(25_000) },
    },
    {
      type: 'message_update',
      assistantMessageEvent: {
        type: 'toolcall_delta',
        contentIndex: 2,
        delta: 'ignored beyond cap',
      },
    },
    {
      type: 'message_update',
      assistantMessageEvent: {
        type: 'toolcall_end',
        contentIndex: 2,
        toolCall: { id: 'tool', name: 'bash', arguments: { command: 'pwd' } },
      },
    },
    { type: 'tool_execution_start', toolCallId: 'tool' },
    {
      type: 'tool_execution_update',
      toolCallId: 'tool',
      partialResult: { content: [{ type: 'text', text: 'abc' }] },
    },
    {
      type: 'tool_execution_update',
      toolCallId: 'tool',
      partialResult: { content: [{ type: 'text', text: 'abcdef' }] },
    },
    {
      type: 'tool_execution_update',
      toolCallId: 'tool',
      partialResult: { content: [{ type: 'text', text: 'Replacement' }] },
    },
    {
      type: 'tool_execution_end',
      toolCallId: 'tool',
      result: { content: [{ type: 'text', text: 'Done' }] },
      isError: true,
    },
    {
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Final' }] },
    },
    { type: 'agent_settled' },
  ]);

  expect(snapshot.view.messages).toEqual([
    { role: 'assistant', content: [{ type: 'text', text: 'Final' }] },
  ]);
  expect(snapshot.view.partial?.blocks).toEqual({});
  expect(snapshot.view).not.toHaveProperty('tools');
  expect(snapshot.view).not.toHaveProperty('tool_order');
  expect(snapshot.view).not.toHaveProperty('last_run_duration');
  expect(snapshot.view).not.toHaveProperty('run_started_at');
});

test('snapshots and appended messages exclude tools, signatures and runtime metadata', () => {
  const streaming = new SessionStreaming();
  const messages = [
    { role: 'user', content: 'Question' },
    {
      role: 'assistant',
      content: [
        { type: 'text' as const, text: 'Answer', textSignature: 'private signature' },
        { type: 'thinking' as const, thinking: 'Reason', thinkingSignature: 'private reasoning' },
        { type: 'toolCall' as const, id: 'call', name: 'bash', arguments: { secret: 'argument' } },
      ],
      usage: { tokens: 100 },
      provider: 'private provider',
    },
    { role: 'toolResult', toolCallId: 'call', content: 'private output' },
  ];
  const before = newView();
  const view = hydrate(before, messages);
  view.session_file = '/private/transcript.jsonl';
  const backendMessages = structuredClone(view.messages);
  const snapshot = streaming.view('session', view);
  const displayed = [
    { role: 'user', content: 'Question' },
    {
      role: 'assistant',
      content: [
        { type: 'text', text: 'Answer' },
        { type: 'thinking', thinking: 'Reason' },
      ],
    },
    { role: 'hidden' },
  ];

  expect(snapshot.messages).toEqual(displayed);
  expect(JSON.stringify(snapshot)).not.toMatch(/private|secret|toolCall|toolResult/);
  expect(snapshot.messages[1]).not.toHaveProperty('usage');
  expect(snapshot).not.toHaveProperty('tools');
  expect(snapshot).not.toHaveProperty('tool_order');
  expect(snapshot).not.toHaveProperty('session_file');
  expect(view.tools.call).toBeDefined();
  expect(view.messages).toEqual(backendMessages);

  streaming.capture(
    'session',
    0,
    { type: 'snapshot', snapshot: { sequence: 0, view: before } },
    { view: before, queued: [] },
  );
  const change = streaming.capture('session', 1, { type: 'view_changed' }, { view, queued: [] });

  expect(change?.messages).toEqual(displayed);
  expect(JSON.stringify(change)).not.toMatch(/private|secret|toolCall|toolResult/);
  expect(change?.messages?.[1]).not.toHaveProperty('usage');
});

test('normal streaming payload is constant as transcript history grows', () => {
  const measurements = [0, 100, 1_000].map((count) => {
    const streaming = new SessionStreaming();
    let view = hydrate(
      newView(),
      Array.from({ length: count }, () => ({ role: 'assistant', content: 'history'.repeat(150) })),
    );
    streaming.capture(
      'session',
      0,
      { type: 'snapshot', snapshot: { sequence: 0, view } },
      { view, queued: [] },
    );
    const baselineBytes = JSON.stringify(streaming.view('session', view)).length;
    let changeBytes = 0;

    for (let sequence = 1; sequence <= 100; sequence++) {
      const event: PiEvent = {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'x' },
      };
      view = applyEvent(view, event);
      const change = streaming.capture(
        'session',
        sequence,
        { type: 'event', event },
        { view, queued: [] },
      );
      const payload = JSON.stringify({ type: 'change', sequence, change });

      expect(change?.messages).toBeUndefined();
      expect(payload).not.toContain('history');
      changeBytes += payload.length;
    }

    return { count, baselineBytes, changeBytes };
  });

  expect(measurements[2]!.baselineBytes).toBeGreaterThan(1_000_000);
  expect(new Set(measurements.map((measurement) => measurement.changeBytes)).size).toBe(1);
  expect(measurements[2]!.changeBytes).toBeLessThan(20_000);
});

test.each([
  { model: { id: 'model', provider: 'fixture', name: null } },
  { model: { id: 'model', provider: 'fixture', thinking_levels: null } },
  { model: { id: 'model', provider: 'fixture', thinking_levels: 'high' } },
  { model: { id: 'model', provider: 'fixture', thinking_levels: [null] } },
  { queued_turns: null },
  { queued_turns: [{ id: 1, message: 'Queued' }] },
  { queued_turns: [{ id: 'turn', message: null }] },
  { available_models: [null] },
  { available_models: [{ id: 'model', provider: 'fixture', name: {} }] },
  { available_models: [{ id: 'model', provider: 'fixture', thinking_levels: ['invalid'] }] },
])('rejects invalid optional model data in changes and snapshots: %j', (fields) => {
  for (const event of [
    { type: 'change', sequence: 1, change: { fields } },
    { type: 'snapshot', sequence: 1, view: { status: 'settled', messages: [], ...fields } },
  ])
    expect(() => parseSessionEvent(JSON.stringify(event), 'session')).toThrow();
});

test.each([
  {},
  { model: null, available_models: [], thinking_levels: [] },
  { queued_turns: [] },
  { queued_turns: [{ id: 'turn', message: 'Queued' }] },
  { model: { id: 'model', provider: 'fixture' } },
  {
    model: { id: 'model', provider: 'fixture', name: '', thinking_levels: [] },
    available_models: [
      { id: 'model', provider: 'fixture' },
      { id: 'other', provider: 'fixture', name: 'Other', thinking_levels: ['off', 'max'] },
    ],
  },
])('accepts valid optional model data in changes and snapshots: %j', (fields) => {
  for (const event of [
    { type: 'change', sequence: 1, change: { fields } },
    { type: 'snapshot', sequence: 1, view: { status: 'settled', messages: [], ...fields } },
  ])
    expect(parseSessionEvent(JSON.stringify(event), 'session')).toEqual(event);
});

test.each([
  null,
  {},
  { start: -1, end: 1, total: 1 },
  { start: 0.5, end: 1.5, total: 2 },
  { start: 2, end: 1, total: 2 },
  { start: 0, end: 2, total: 1 },
  { start: 0, end: 1, total: 2 },
  { start: 0, end: 0, total: 9007199254740992 },
  { start: '0', end: 0, total: 0 },
])('rejects invalid snapshot history: %j', (history) => {
  const event = {
    type: 'snapshot',
    sequence: 1,
    history,
    view: { status: 'settled', messages: [] },
  };

  expect(() => parseSessionEvent(JSON.stringify(event), 'session')).toThrow();
});

test.each([
  { start: 0, end: 0, total: 0 },
  { start: 5, end: 5, total: 10 },
  { start: 10, end: 10, total: 10 },
])('accepts valid empty page history: %j', (history) => {
  const event = {
    type: 'snapshot',
    sequence: 1,
    history,
    view: { status: 'settled', messages: [] },
  };

  expect(parseSessionEvent(JSON.stringify(event), 'session')).toEqual(event);
});

test('changes preserve page offsets and count only appended semantic messages', () => {
  const original: Snapshot = {
    sequence: 1,
    history: { start: 50, end: 51, total: 51 },
    view: { status: 'working', messages: [{ role: 'user', content: 'Existing' }] },
  };
  const fields = applySessionChange(original, {
    type: 'change',
    sequence: 2,
    change: { fields: { title: 'New title' } },
  });
  const next = applySessionChange(fields, {
    type: 'change',
    sequence: 3,
    change: { messages: [{ role: 'user' }, { role: 'assistant' }] },
  });

  expect(fields.history).toEqual(original.history);
  expect(next.history).toEqual({ start: 50, end: 53, total: 53 });
  expect(original.history).toEqual({ start: 50, end: 51, total: 51 });
  expect(next.view.messages).toHaveLength(3);
  expect(parseSessionEvent(JSON.stringify({ ...next, type: 'snapshot' }), 'session')).toEqual({
    ...next,
    type: 'snapshot',
  });
  const legacy = applySessionChange(
    { sequence: 0, view: original.view },
    {
      type: 'change',
      sequence: 1,
      change: { messages: [{ role: 'user' }] },
    },
  );
  expect(legacy).not.toHaveProperty('history');
});

test.each([
  { type: 'change', sequence: -1, change: {} },
  { type: 'change', sequence: 1.5, change: {} },
  { type: 'change', sequence: 1, change: { fields: { messages: [] } } },
  {
    type: 'change',
    sequence: 1,
    change: { partial: { blocks: { 0: { type: 'text', delta: 3 } } } },
  },
  { type: 'change', sequence: 1, change: { tools: { tool: { argsDelta: [] } } } },
  { type: 'change', sequence: 1, view: { status: 'working', messages: [] } },
  { type: 'snapshot', sequence: 1, view: { status: 'working', messages: 'invalid' } },
])('rejects invalid protocol operations: %j', (event) => {
  expect(() => parseSessionEvent(JSON.stringify(event), 'session')).toThrow();
});
