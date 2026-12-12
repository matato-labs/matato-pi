import type { SessionChange } from '../../shared/apiTypes.ts';

import {
  noticeSnapshot,
  toolRunning,
  updateHint,
  viewSnapshot,
  type Hints,
} from './presentation.ts';
import type { SessionRecord, SessionUpdate, SessionView } from './types.ts';

const emptyHints = (): Hints => ({ notices: [] });

type Baseline = {
  view?: SessionView;
  queue: SessionView['queue'];
  queuedTurns: SessionView['queued_turns'];
  metadata?: string;
};

/** Capture display changes synchronously, before notification delivery can be delayed. */
export class SessionStreaming {
  private readonly baselines = new Map<string, Baseline>();

  private readonly hints = new Map<string, Hints>();

  /** Release transcript references when a runtime exits. */
  release(id: string): void {
    this.baselines.delete(id);
  }

  /** Discard display hints from the archived conversation. */
  clearHints(id: string): void {
    this.hints.delete(id);
  }

  /** Include authoritative metadata only when it changes. */
  metadata(id: string, record: SessionRecord | null): SessionRecord | undefined {
    const baseline = this.baselines.get(id);

    if (!baseline || !record) return undefined;

    const encoded = JSON.stringify(record);

    if (baseline.metadata === encoded) return undefined;

    baseline.metadata = encoded;

    return record;
  }

  /** Convert an initial or recovery view, including hints published without subscribers. */
  view = (id: string, view: SessionView) => viewSnapshot(view, this.hints.get(id) ?? emptyHints());

  private updateHints(id: string, sequence: number, update: SessionUpdate): void {
    if (update.type !== 'hint') return;

    const hints = this.hints.get(id) ?? emptyHints();
    this.hints.delete(id);
    this.hints.set(id, updateHint(hints, update.event, sequence));
    if (this.hints.size > 128) this.hints.delete(this.hints.keys().next().value!);
  }

  private hintFields(
    id: string,
    update: SessionUpdate,
    view: SessionView | undefined,
  ): SessionChange['fields'] {
    if (update.type !== 'hint') return {};

    const next = this.hints.get(id)!;

    if (update.event.method === 'set_editor_text') return { editor_text: next.editor_text };
    if (update.event.method === 'setTitle') return { title: next.title };

    return { notices: noticeSnapshot(view?.notices ?? [], next) };
  }

  /** Capture only changed state. Never clone or serialize unchanged transcript history. */
  capture(
    id: string,
    sequence: number,
    update: SessionUpdate,
    state: { view?: SessionView; queued: Array<string>; queuedTurns?: SessionView['queued_turns'] },
  ): SessionChange | undefined {
    const { view, queued, queuedTurns = [] } = state;
    const previous = this.baselines.get(id);
    this.updateHints(id, sequence, update);
    const queue = combinedQueue(view, queued);
    this.baselines.set(id, { view, queue, queuedTurns, metadata: previous?.metadata });

    if (needsSnapshot(update, previous, view)) return undefined;

    const change =
      view && previous?.view
        ? viewChanges(previous.view, view, this.hints.get(id) ?? emptyHints())
        : {};
    change.fields = { ...change.fields, ...this.hintFields(id, update, view) };

    if (JSON.stringify(previous?.queue) !== JSON.stringify(queue)) change.fields.queue = queue;
    if (JSON.stringify(previous?.queuedTurns) !== JSON.stringify(queuedTurns))
      change.fields.queued_turns = queuedTurns;
    if (offlineError(update, view)) change.fields.error = update.error;

    return change;
  }
}

function combinedQueue(view: SessionView | undefined, queued: Array<string>): SessionView['queue'] {
  return {
    steering: view?.queue.steering ?? [],
    followUp: [...(view?.queue.followUp ?? []), ...queued],
  };
}

function needsSnapshot(
  update: SessionUpdate,
  previous: Baseline | undefined,
  view: SessionView | undefined,
): boolean {
  if (update.type === 'snapshot' || (view && !previous?.view)) return true;
  if (update.type !== 'event') return false;

  const id = startedToolId(update.event);

  // Reused provider IDs need authoritative order, including tools omitted from paged history.
  return id !== undefined && previous?.view?.tools[id]?.status === 'done';
}

function startedToolId(
  event: Extract<SessionUpdate, { type: 'event' }>['event'],
): string | undefined {
  if (event.type === 'tool_execution_start') return event.toolCallId;
  if (event.type !== 'message_update') return undefined;

  const update = event.assistantMessageEvent;

  return update.type === 'toolcall_start' ? update.id : undefined;
}

function offlineError(
  update: SessionUpdate,
  view: SessionView | undefined,
): update is Extract<SessionUpdate, { error: string }> {
  return !view && (update.type === 'command_error' || update.type === 'exit');
}

function viewChanges(previous: SessionView, next: SessionView, hints: Hints): SessionChange {
  const {
    messages: _messages,
    partial: _partial,
    tool_running: _toolRunning,
    ...fields
  } = viewSnapshot({ ...next, messages: [], partial: { blocks: {} }, tools: {} }, hints);
  const change: SessionChange = {
    fields: Object.fromEntries(
      Object.entries(fields).filter(
        ([key]) => previous[key as keyof SessionView] !== next[key as keyof SessionView],
      ),
    ),
  };

  if (
    (next.tools !== previous.tools || next.status !== previous.status) &&
    toolRunning(previous) !== toolRunning(next)
  )
    change.fields!.tool_running = toolRunning(next);

  if (next.messages !== previous.messages) {
    if (next.messages.length < previous.messages.length)
      throw new Error('Transcript changed without a snapshot');

    change.messages = viewSnapshot(
      { ...next, messages: next.messages.slice(previous.messages.length), tools: {} },
      emptyHints(),
    ).messages;
  }

  if (next.partial !== previous.partial)
    change.partial = partialChanges(previous.partial, next.partial);

  return change;
}

function partialChanges(
  previous: SessionView['partial'],
  next: SessionView['partial'],
): NonNullable<SessionChange['partial']> {
  const blocks: NonNullable<SessionChange['partial']>['blocks'] = {};
  const reset = Object.keys(next.blocks).length === 0;

  for (const [index, block] of Object.entries(next.blocks)) {
    const old = previous.blocks[Number(index)];

    if (old === block || block.type === 'tool_call') continue;

    blocks[index] =
      old?.type === block.type && block.content.startsWith(old.content)
        ? { type: block.type, delta: block.content.slice(old.content.length) }
        : block;
  }

  return { reset, blocks };
}
