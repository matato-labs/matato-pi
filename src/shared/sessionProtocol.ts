import type { SessionChange, SessionView, Snapshot, SnapshotEvent, Tool } from './apiTypes.ts';

export const sessionDisplayTextBytes = 24_000;

type ChangeEvent = Extract<SnapshotEvent, { type: 'change' }>;
type ToolChange = NonNullable<SessionChange['tools']>[string];

function applyPartial(view: SessionView, change: NonNullable<SessionChange['partial']>): void {
  const blocks: NonNullable<SessionView['partial']>['blocks'] = change.reset
    ? {}
    : { ...view.partial?.blocks };

  for (const [index, block] of Object.entries(change.blocks)) {
    if (block.delta !== undefined && !blocks[index])
      throw new Error('Partial delta has no baseline');

    const content =
      block.delta === undefined ? (block.content ?? '') : blocks[index]!.content + block.delta;
    blocks[index] = { type: block.type, content };
  }

  view.partial = { blocks };
}

function updateTool(old: Tool | undefined, update: ToolChange): Tool {
  if (update.value) return update.value;
  if (!old) throw new Error('Tool delta has no baseline');

  const result =
    update.resultDelta === undefined
      ? old.result
      : {
          content: [
            {
              type: 'text' as const,
              text: (old.result?.content[0]?.text ?? '') + update.resultDelta,
            },
          ],
        };

  return { ...old, args: old.args + (update.argsDelta ?? ''), result };
}

function applyTools(view: SessionView, tools: NonNullable<SessionChange['tools']>): void {
  view.tools = { ...view.tools };

  for (const [id, update] of Object.entries(tools))
    view.tools[id] = updateTool(view.tools[id], update);
}

/** Apply one consecutive semantic change without rebuilding unchanged history. */
export function applySessionChange(snapshot: Snapshot, event: ChangeEvent): Snapshot {
  const change = event.change;
  const view = { ...snapshot.view, ...change.fields };

  if (change.messages?.length) view.messages = [...view.messages, ...change.messages];
  if (change.partial) applyPartial(view, change.partial);
  if (change.tools) applyTools(view, change.tools);
  if (change.toolOrder?.length) view.tool_order = [...(view.tool_order ?? []), ...change.toolOrder];

  const appended = change.messages?.length ?? 0;

  return {
    sequence: event.sequence,
    view,
    metadata: event.metadata ?? snapshot.metadata,
    ...(snapshot.history
      ? {
          history: {
            ...snapshot.history,
            end: snapshot.history.end + appended,
            total: snapshot.history.total + appended,
          },
        }
      : {}),
  };
}

/** Reject stale updates and require a full baseline before applying deltas. */
export function sequenceAction(
  current: number,
  event: SnapshotEvent,
): 'ignore' | 'apply' | 'refetch' {
  if (event.sequence <= current) return 'ignore';
  if (event.type === 'snapshot') return 'apply';

  return current >= 0 && event.type === 'change' && event.sequence === current + 1
    ? 'apply'
    : 'refetch';
}
