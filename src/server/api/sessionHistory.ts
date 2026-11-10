import type { SessionView } from '../../domain/sessions/index.ts';
import type { Snapshot } from '../../shared/apiTypes.ts';

import { ApiError } from './errors.ts';

export type HistoryQuery = { history_limit?: string; before?: string };

function integer(value: string | undefined, name: string, minimum: number): number | undefined {
  if (value === undefined) return undefined;

  if (typeof value !== 'string') throw new ApiError(422, `Invalid ${name}`);

  const parsed = Number(value);

  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed < minimum)
    throw new ApiError(422, `Invalid ${name}`);

  return parsed;
}

export function historyOptions(query: HistoryQuery): { limit?: number; before?: number } {
  const limit = integer(query.history_limit, 'history_limit', 1);
  const before = integer(query.before, 'before', 0);

  if (limit !== undefined && limit > 100) throw new ApiError(422, 'Invalid history_limit');

  return { limit, before };
}

function messageToolIds(message: SessionView['messages'][number]): Array<string> {
  if (!Array.isArray(message.content)) return [];

  return message.content.flatMap((block) => (block.type === 'toolCall' ? [block.id] : []));
}

/** Slice semantic history before display conversion, retaining live delta baselines. */
export function sessionHistory(
  view: SessionView,
  query: HistoryQuery,
): { view: SessionView; history?: Snapshot['history'] } {
  const { limit, before = view.messages.length } = historyOptions(query);
  const total = view.messages.length;

  if (before > total) throw new ApiError(422, 'Invalid before');
  if (limit === undefined) return { view };

  const start = Math.max(0, before - limit);
  const messages = view.messages.slice(start, before);
  const ids = new Set(messages.flatMap(messageToolIds));

  for (const block of Object.values(view.partial.blocks))
    if (block.type === 'tool_call') ids.add(block.content);

  const tools = Object.fromEntries(
    Object.entries(view.tools).filter(([id, tool]) => ids.has(id) || tool.status !== 'done'),
  );

  return {
    history: { start, end: before, total },
    view: {
      ...view,
      messages,
      tools,
      tool_order: view.tool_order.filter((id) => Object.hasOwn(tools, id)),
    },
  };
}
