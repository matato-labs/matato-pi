import type { ContentBlock, DialogRequest, Message, SessionView } from './types.ts';

export type Hints = {
  editor_text?: { id: string; text: string };
  title?: string;
  notices: Array<{ id: string; message: string }>;
};

function block(value: ContentBlock) {
  if (value.type !== 'toolCall') return value;

  return {
    ...value,
    arguments:
      typeof value.arguments === 'string' ? value.arguments : JSON.stringify(value.arguments),
  };
}

function message(value: Message) {
  if (typeof value.content === 'string' || value.content === undefined)
    return { ...value, content: value.content };

  return { ...value, content: value.content.map(block) };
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

/**
 * Convert a semantic session view to the UI wire shape and merge display hints.
 * @param view - Current session view, including messages, tools, and dialog state.
 * @param hints - Cached notices, editor text, and title used when needed.
 * @returns A view with normalized status, tool arguments, text results, and UI hints.
 * @throws {TypeError} If tool arguments cannot be JSON-serialized.
 */
export function viewSnapshot(view: SessionView, hints: Hints) {
  const tools = Object.fromEntries(
    Object.entries(view.tools).map(([key, tool]) => [
      key,
      {
        ...tool,
        result: tool.result
          ? { content: tool.result.content.filter((part) => part.type === 'text') }
          : null,
      },
    ]),
  );

  return {
    ...view,
    status: status(view.status),
    messages: view.messages.map(message),
    tools,
    dialog: dialog(view.dialog),
    notices: noticeSnapshot(view.notices, hints),
    editor_text: view.editor_text ?? hints.editor_text ?? null,
    title: view.title ?? hints.title ?? null,
  };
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
    return { ...hints, editor_text: { id: `${sequence}:${event.id}`, text: event.text ?? '' } };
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
