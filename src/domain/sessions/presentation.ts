import type { MessageBlock, SessionView as UiSessionView } from '../../shared/apiTypes.ts';

import type { ContentBlock, DialogRequest, Message, SessionView } from './types.ts';

export type Hints = {
  editor_text?: NonNullable<UiSessionView['editor_text']>;
  title?: string;
  notices: Array<{ id: string; message: string }>;
};

function block(value: ContentBlock): Array<MessageBlock> {
  if (value.type === 'text') return [{ type: 'text', text: value.text }];
  if (value.type === 'thinking') return [{ type: 'thinking', thinking: value.thinking }];
  if (value.type === 'image')
    return [{ type: 'image', data: value.data, mimeType: value.mimeType }];

  return [];
}

function message(value: Message) {
  return {
    role: value.role,
    ...(value.timestamp === undefined ? {} : { timestamp: value.timestamp }),
    content: typeof value.content === 'string' ? value.content : value.content?.flatMap(block),
    ...(value.summary === undefined ? {} : { summary: value.summary }),
    ...(value.stopReason === 'aborted' ||
    value.stopReason === 'toolUse' ||
    value.stopReason === 'error'
      ? { stopReason: value.stopReason }
      : {}),
    ...(value.stopReason === 'error' ? { errorMessage: value.errorMessage } : {}),
  };
}

function dialog(value: DialogRequest | null) {
  if (!value) return null;

  const method = value.method;

  if (method !== 'select' && method !== 'confirm' && method !== 'input' && method !== 'editor')
    return null;

  return {
    id: value.id,
    method,
    title: value.title ?? '',
    message: value.message,
    options: value.options,
    prefill: value.prefill,
    placeholder: value.placeholder,
  };
}

function status(value: SessionView['status']) {
  if (value === 'idle' || value === 'completed') return 'settled';

  return value === 'error' ? 'failed' : value;
}

export function noticeSnapshot(notices: SessionView['notices'], hints: Hints) {
  return [
    ...notices.map((notice) => ({
      message: notice.message ?? notice.text ?? '',
      type: notice.notifyType,
    })),
    ...hints.notices.map((notice) => ({ message: notice.message })),
  ];
}

export function toolRunning(view: SessionView) {
  return (
    ['working', 'waiting_for_input', 'retrying', 'compacting'].includes(status(view.status)) &&
    Object.values(view.tools).some((tool) => tool.status === 'running')
  );
}

/**
 * Convert a semantic session view to the UI wire shape and merge display hints.
 * @param view - Current session view, including messages, tools, and dialog state.
 * @param hints - Cached notices, editor text, and title used when needed.
 * @returns Only display data; tool state and backend metadata stay on the server.
 */
export function viewSnapshot(view: SessionView, hints: Hints): UiSessionView {
  return {
    status: status(view.status),
    ...(toolRunning(view) && { tool_running: true }),
    token_usage: view.token_usage,
    // Empty markers preserve source positions for history cursors and message IDs.
    messages: view.messages.map((value) =>
      ['user', 'assistant', 'custom', 'branchSummary', 'compactionSummary'].includes(value.role)
        ? message(value)
        : { role: 'hidden' },
    ),
    partial: {
      blocks: Object.fromEntries(
        Object.entries(view.partial.blocks).filter(([, value]) => value.type !== 'tool_call'),
      ),
    },
    queue: view.queue,
    ...(view.queued_turns ? { queued_turns: view.queued_turns } : {}),
    error: view.error,
    commands: view.commands.map(({ name, description }) => ({ name, description })),
    commands_error: view.commands_error,
    dialog: dialog(view.dialog),
    notices: noticeSnapshot(view.notices, hints),
    editor_text: view.editor_text ?? hints.editor_text ?? null,
    title: view.title ?? hints.title ?? null,
  };
}

export function editorHint(event: DialogRequest, id: string) {
  return { id, text: event.text ?? '', ...(event.hasImages && { hasImages: true }) };
}

/**
 * Apply an editor, title, status, or widget hint without mutating the previous hints.
 * @param hints - Previous display hints.
 * @param event - Hint event; callers must supply a supported hint method.
 * @param sequence - Sequence used to identify editor updates.
 * @returns Updated hints; status and widget updates retain at most five nonempty notices.
 */
export function updateHint(hints: Hints, event: DialogRequest, sequence: number): Hints {
  if (event.method === 'set_editor_text')
    return { ...hints, editor_text: editorHint(event, `${sequence}:${event.id}`) };
  if (event.method === 'setTitle') return { ...hints, title: event.title ?? event.text ?? '' };

  const notice =
    event.method === 'setStatus'
      ? { id: `status:${event.statusKey}`, message: event.statusText ?? '' }
      : { id: `widget:${event.widgetKey}`, message: event.widgetLines?.join('\n') ?? '' };

  return {
    ...hints,
    notices: [...hints.notices.filter((item) => item.id !== notice.id), notice]
      .filter((item) => item.message)
      .slice(-5),
  };
}
