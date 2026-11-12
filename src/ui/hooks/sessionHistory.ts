import type { Snapshot } from '../apiTypes.ts';

/** Prepend only within an observed unchanged history interval and matching boundary. */
export function prependHistory(
  current: Snapshot,
  page: Snapshot,
  minimumSequence = current.sequence,
): Snapshot | null {
  if (
    !current.history ||
    !page.history ||
    page.sequence < minimumSequence ||
    page.sequence > current.sequence ||
    page.history.total !== current.history.total ||
    page.history.end !== current.history.start
  )
    return null;

  return {
    ...current,
    history: { ...current.history, start: page.history.start },
    view: {
      ...current.view,
      messages: [...page.view.messages, ...current.view.messages],
      tools: { ...page.view.tools, ...current.view.tools },
      tool_order: [
        ...new Set([...(page.view.tool_order ?? []), ...(current.view.tool_order ?? [])]),
      ],
    },
  };
}
