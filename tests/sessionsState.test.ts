import { expect, test } from 'vitest';

import {
  applyEvent,
  capEvent,
  hydrate,
  newView,
  partialText,
  validateTurn,
  type Message,
  type PartialEvent,
} from '../src/domain/sessions/index.js';

const partial = (view: ReturnType<typeof newView>, event: PartialEvent) =>
  applyEvent(view, { type: 'message_update', assistantMessageEvent: event });

test('indexed text/thinking streams preserve order and agent_end never settles', () => {
  let view = applyEvent(newView(), { type: 'agent_start' }, 100);

  view = partial(view, { type: 'text_delta', contentIndex: 1, delta: 'world' });
  view = partial(view, { type: 'text_delta', contentIndex: 0, delta: 'Hello ' });
  view = partial(view, { type: 'thinking_delta', contentIndex: 2, delta: 'thinking' });

  expect(partialText(view)).toBe('Hello world');
  expect(partialText(view, 'thinking')).toBe('thinking');
  expect(applyEvent(view, { type: 'agent_end' }).status).toBe('working');

  const settled = applyEvent(view, { type: 'agent_settled' }, 150);

  expect(settled.status).toBe('settled');
  expect(settled.last_run_duration).toBe(50);
});

test('tool preparation accumulates arguments while tool progress replaces previous result', () => {
  let view = partial(newView(), {
    type: 'toolcall_start',
    contentIndex: 0,
    id: 'tool',
    toolName: 'bash',
  });

  view = partial(view, { type: 'toolcall_delta', contentIndex: 0, delta: '{"command":' });

  expect(view.tools.tool?.args).toBe('{"command":');

  view = partial(view, {
    type: 'toolcall_end',
    contentIndex: 0,
    toolCall: { name: 'read', arguments: { path: 'file' } },
  });
  view = applyEvent(view, {
    type: 'tool_execution_update',
    toolCallId: 'tool',
    partialResult: { content: [{ type: 'text', text: 'old' }] },
  });
  view = applyEvent(view, {
    type: 'tool_execution_end',
    toolCallId: 'tool',
    result: { content: [{ type: 'text', text: 'new' }] },
    isError: true,
  });

  expect(view.tool_order).toEqual(['tool']);
  expect(view.tools.tool?.name).toBe('read');
  expect(view.tools.tool?.result?.content).toEqual([{ type: 'text', text: 'new' }]);
  expect(view.tools.tool?.error).toBe(true);
});

test('warm snapshots retain all messages/tools and cap Unicode payloads without invalid UTF8', () => {
  const messages: Array<Message> = Array.from({ length: 210 }, (_, index) => ({
    role: 'assistant',
    content: [{ type: 'toolCall', id: String(index), name: 'bash', arguments: {} }],
  }));
  const view = hydrate(newView(), messages, { isCompacting: true, isStreaming: true });

  expect(view.messages).toHaveLength(210);
  expect(view.tool_order).toHaveLength(210);
  expect(view.status).toBe('compacting');

  const event = capEvent({
    type: 'message_update',
    assistantMessageEvent: { type: 'text_delta', delta: '😀'.repeat(30000) },
  });

  expect(JSON.stringify(event)).not.toContain('�');

  if (event.type === 'message_update')
    expect(Buffer.byteLength(event.assistantMessageEvent.delta!)).toBe(24000);
});

test('queue updates merge, interrupted replays stay interrupted and images fit maximal admitted envelope', () => {
  const view = applyEvent(newView(), {
    type: 'queue_update',
    steering: ['steer'],
    followUp: ['later'],
  });

  expect(applyEvent(view, { type: 'queue_update', followUp: [] }).queue).toEqual({
    steering: ['steer'],
    followUp: [],
  });
  expect(hydrate(newView(true), []).status).toBe('interrupted');
  expect(() =>
    validateTurn(
      { message: '', images: [{ mimeType: 'image/png', data: 'A'.repeat(14000000) }] },
      'image',
      'test',
    ),
  ).not.toThrow();
  expect(() =>
    validateTurn(
      { message: '', images: [{ mimeType: 'image/png', data: 'A'.repeat(14000004) }] },
      'image',
      'test',
    ),
  ).toThrow('14 MB');
});
