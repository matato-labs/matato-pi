import { sessionDisplayTextBytes } from '../../shared/sessionProtocol.ts';

import { addTokenUsage, tokenUsage } from './tokenUsage.ts';

import type {
  ContentBlock,
  JsonValue,
  Message,
  PartialEvent,
  PiEvent,
  RpcCommand,
  RpcData,
  SessionStatus,
  SessionView,
  ToolResult,
  ToolView,
} from './types.ts';

export const activeStatuses = ['working', 'waiting_for_input', 'retrying', 'compacting'];

/**
 * Create an empty runtime view before state discovery.
 * @param interrupted - Whether the prior runtime ended without confirmed completion.
 * @returns The initial session view.
 */
export function newView(interrupted = false): SessionView {
  return {
    status: 'starting',
    token_usage: tokenUsage([], null),
    interrupted,
    messages: [],
    partial: { blocks: {} },
    tools: {},
    tool_order: [],
    queue: { steering: [], followUp: [] },
    dialog: null,
    notices: [],
    editor_text: null,
    title: null,
    model: null,
    thinking_level: null,
    session_file: null,
    session_id: null,
    error: null,
    commands: [],
    commands_error: null,
    run_started_at: null,
    last_run_duration: null,
  };
}

/**
 * Limit text to 24,000 UTF-8 bytes without splitting a multibyte character.
 * @param text - The text to bound.
 * @returns The original or safely truncated text.
 */
export function capText(text: string): string {
  const bytes = new TextEncoder().encode(text);

  if (bytes.length <= sessionDisplayTextBytes) return text;

  let end = sessionDisplayTextBytes;

  while ((bytes[end]! & 0xc0) === 0x80) end--;

  return new TextDecoder().decode(bytes.subarray(0, end));
}

function capValue(value: JsonValue): JsonValue {
  if (typeof value === 'string') return capText(value);

  if (Array.isArray(value)) return value.map(capValue);

  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, capValue(item)]));

  return value;
}

/**
 * Clone an event and bound every nested string for delivery.
 * @param event - The event to normalize.
 * @returns The cloned event with capped strings.
 */
export function capEvent(event: PiEvent): PiEvent {
  return capValue(JSON.parse(JSON.stringify(event)) as JsonValue) as PiEvent;
}

const printable = (value: JsonValue | undefined): string =>
  capText(typeof value === 'string' ? value : JSON.stringify(value ?? {}));

function capBlock(block: ContentBlock): Array<ContentBlock> {
  if (block.type === 'image') return [];

  if (block.type === 'text') return [{ ...block, text: capText(block.text) }];

  if (block.type === 'thinking') return [{ ...block, thinking: capText(block.thinking) }];

  return [{ ...block, arguments: printable(block.arguments) }];
}

/**
 * Bound message content, remove image blocks, and render tool arguments as text.
 * @param message - The message to normalize.
 * @returns The message with bounded display content.
 */
export function capMessage(message: Message): Message {
  if (typeof message.content === 'string') return { ...message, content: capText(message.content) };

  return { ...message, ...(message.content ? { content: message.content.flatMap(capBlock) } : {}) };
}

function capResult(result: ToolResult | undefined): ToolResult | null {
  if (!result) return null;

  return {
    content: [
      {
        type: 'text',
        text: capText(
          result.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n'),
        ),
      },
    ],
  };
}

function putTool(view: SessionView, tool: ToolView): void {
  if (!view.tools[tool.id]) view.tool_order.push(tool.id);

  view.tools[tool.id] = tool;
}

function hydrateTool(view: SessionView, message: Message): void {
  if (!Array.isArray(message.content)) return;

  if (message.role === 'assistant') {
    message.content.forEach((call) => {
      if (call.type === 'toolCall')
        putTool(view, {
          id: call.id,
          name: call.name,
          args: printable(call.arguments),
          result: null,
          status: 'done',
          error: false,
        });
    });
  }

  if (message.role === 'toolResult' && message.toolCallId)
    putTool(view, {
      id: message.toolCallId,
      name: message.toolName ?? '',
      args: view.tools[message.toolCallId]?.args ?? '{}',
      result: capResult({ content: message.content }),
      status: 'done',
      error: message.isError ?? false,
    });
}

function discoveredStatus(view: SessionView, data: RpcData): SessionStatus {
  if (view.interrupted) return 'interrupted';

  if (data.isCompacting) return 'compacting';

  return data.isStreaming ? 'working' : 'settled';
}

/**
 * Build a session view from saved messages and discovered runtime state.
 * @param view - The view whose defaults and interrupted state are retained.
 * @param messages - The saved or discovered transcript messages.
 * @param data - The optional runtime discovery data.
 * @returns The hydrated view with message and tool history.
 */
export function hydrate(
  view: SessionView,
  messages: Array<Message>,
  data: RpcData = {},
): SessionView {
  const result: SessionView = {
    ...view,
    messages: messages.map(capMessage),
    token_usage: tokenUsage(messages, data.model ?? view.model),
    tools: {},
    tool_order: [],
  };

  messages.forEach((message) => hydrateTool(result, message));

  return {
    ...result,
    status: discoveredStatus(view, data),
    model: data.model ?? view.model,
    thinking_level: data.thinkingLevel ?? view.thinking_level,
    session_file: data.sessionFile ?? view.session_file,
    session_id: data.sessionId ?? view.session_id,
  };
}

const statusEvents: Partial<Record<PiEvent['type'], SessionStatus>> = {
  compaction_start: 'compacting',
  auto_retry_start: 'retrying',
  summarization_retry_scheduled: 'retrying',
  summarization_retry_attempt_start: 'retrying',
};

/**
 * Apply one runtime event to the current display state.
 * @param view - The current session view.
 * @param event - The runtime event to apply.
 * @param now - The monotonic timestamp used to measure run duration.
 * @returns The updated view, or the original when no change applies.
 */
export function applyEvent(
  view: SessionView,
  event: PiEvent,
  now = performance.now(),
): SessionView {
  const status = statusEvents[event.type];

  if (status) return { ...view, status };

  switch (event.type) {
    case 'agent_start':
      return { ...view, status: 'working', interrupted: false, run_started_at: now };
    case 'agent_settled':
      return {
        ...view,
        status: 'settled',
        partial: { blocks: {} },
        dialog: null,
        error: null,
        run_started_at: null,
        last_run_duration: view.run_started_at === null ? null : now - view.run_started_at,
      };
    case 'queue_update':
      return {
        ...view,
        queue: {
          steering: event.steering ?? view.queue.steering,
          followUp: event.followUp ?? view.queue.followUp,
        },
      };
    default:
      return messageEvent(view, event);
  }
}

function messageEvent(view: SessionView, event: PiEvent): SessionView {
  switch (event.type) {
    case 'message_start':
      return event.message.role === 'assistant' ? { ...view, partial: { blocks: {} } } : view;
    case 'message_end':
      return {
        ...view,
        messages: [...view.messages, capMessage(event.message)],
        token_usage: addTokenUsage(
          view.token_usage ?? tokenUsage(view.messages, view.model),
          event.message,
        ),
        partial: { blocks: {} },
      };
    case 'message_update':
      return applyPartial(view, event.assistantMessageEvent);
    case 'extension_error':
      return { ...view, error: event.error };
    case 'thinking_level_changed':
      return { ...view, thinking_level: event.level };
    default:
      return toolOrDialogEvent(view, event);
  }
}

function toolOrDialogEvent(view: SessionView, event: PiEvent): SessionView {
  switch (event.type) {
    case 'tool_execution_start':
    case 'tool_execution_update':
    case 'tool_execution_end':
      return toolEvent(view, event);
    case 'extension_ui_request':
      if (['select', 'confirm', 'input', 'editor'].includes(event.method))
        return { ...view, dialog: event, status: 'waiting_for_input' };
      if (event.method === 'notify')
        return { ...view, notices: [event, ...view.notices.slice(0, 4)] };
      return view;
    default:
      return view;
  }
}

function toolEvent(
  view: SessionView,
  event: Extract<PiEvent, { toolCallId: string }>,
): SessionView {
  const result = { ...view, tools: { ...view.tools }, tool_order: [...view.tool_order] };
  const old = view.tools[event.toolCallId];

  putTool(result, {
    id: event.toolCallId,
    name: event.toolName ?? old?.name ?? '',
    args: event.args === undefined ? (old?.args ?? '{}') : printable(event.args),
    result: capResult(event.type === 'tool_execution_end' ? event.result : event.partialResult),
    status: event.type === 'tool_execution_end' ? 'done' : 'running',
    error: event.isError ?? false,
  });

  return result;
}

function applyPartial(view: SessionView, event: PartialEvent): SessionView {
  const index = event.contentIndex;

  if (index === undefined) return view;

  const kind = event.type.split('_')[0];

  if (kind !== 'text' && kind !== 'thinking') return partialTool(view, event, index);

  const content = event.type.endsWith('_delta')
    ? (view.partial.blocks[index]?.content ?? '') + (event.delta ?? '')
    : (event.content ?? '');

  return {
    ...view,
    partial: {
      blocks: { ...view.partial.blocks, [index]: { type: kind, content: capText(content) } },
    },
  };
}

function partialTool(view: SessionView, event: PartialEvent, index: number): SessionView {
  const result = {
    ...view,
    tools: { ...view.tools },
    tool_order: [...view.tool_order],
    partial: { blocks: { ...view.partial.blocks } },
  };

  if (event.type === 'toolcall_start' && event.id) {
    result.partial.blocks[index] = { type: 'tool_call', content: event.id };
    putTool(result, {
      id: event.id,
      name: event.toolName ?? '',
      args: '',
      result: null,
      status: 'preparing',
      error: false,
    });

    return result;
  }

  const id = event.toolCall?.id ?? view.partial.blocks[index]?.content;
  const tool = id ? view.tools[id] : undefined;

  if (tool) updatePartialTool(result, tool, event);

  return result;
}

function updatePartialTool(result: SessionView, tool: ToolView, event: PartialEvent): void {
  if (event.type === 'toolcall_delta')
    result.tools[tool.id] = { ...tool, args: capText(tool.args + (event.delta ?? '')) };

  if (event.type === 'toolcall_end' && event.toolCall)
    result.tools[tool.id] = {
      ...tool,
      name: event.toolCall.name,
      args: printable(event.toolCall.arguments),
    };
}

/**
 * Apply successful model or thinking-level command data to the display state.
 * @param view - The current session view.
 * @param command - The successful runtime command.
 * @param data - The response data.
 * @returns The updated view, or the original for unrelated commands.
 */
export function commandView(view: SessionView, command: RpcCommand, data: RpcData): SessionView {
  if (command.type === 'set_model')
    return {
      ...view,
      model: {
        ...data,
        id: data.id ?? command.modelId,
        provider: data.provider ?? command.provider,
      },
    };

  if (command.type === 'set_thinking_level') return { ...view, thinking_level: command.level };

  if (command.type === 'cycle_model')
    return {
      ...view,
      model: data.model ?? view.model,
      thinking_level: data.thinkingLevel ?? view.thinking_level,
    };

  if (command.type === 'cycle_thinking_level')
    return { ...view, thinking_level: data.level ?? view.thinking_level };

  return view;
}

/**
 * Join streamed text or thinking blocks in content-index order.
 * @param view - The view containing partial blocks.
 * @param kind - The block kind to collect; defaults to text.
 * @returns The combined partial text.
 */
export function partialText(view: SessionView, kind: 'text' | 'thinking' = 'text'): string {
  return Object.entries(view.partial.blocks)
    .sort(([a], [b]) => Number(a) - Number(b))
    .flatMap(([, block]) => (block.type === kind ? [block.content] : []))
    .join('');
}
