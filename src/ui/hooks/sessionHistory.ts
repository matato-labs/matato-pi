import type { Snapshot } from '../apiTypes.ts';
import { api } from '../api.ts';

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

interface HistoryReaderOptions {
  id: string;
  signal: AbortSignal;
  current: () => Snapshot | null;
  minimumSequence: () => number;
  install: (snapshot: Snapshot) => void;
  loading: (value: boolean) => void;
  error: (value: string) => void;
  generation: () => number;
}

function installHistoryPage(options: HistoryReaderOptions, page: Snapshot): void {
  const latest = options.current();
  const merged = latest && prependHistory(latest, page, options.minimumSequence());

  if (merged) options.install(merged);
  else options.error('The conversation changed. Try loading older messages again.');
}

async function readHistoryPage(
  options: HistoryReaderOptions,
  before: number,
  readGeneration: number,
): Promise<void> {
  const { id, signal, generation, error } = options;
  const isCurrent = () => !signal.aborted && generation() === readGeneration;

  try {
    const page = await api.snapshot(id, signal, before);

    if (isCurrent()) installHistoryPage(options, page);
  } catch (reason) {
    if (isCurrent())
      error(reason instanceof Error ? reason.message : 'Could not load older messages. Try again.');
  }
}

export function historyReader(options: HistoryReaderOptions): () => Promise<void> {
  const { signal, current, loading, error, generation } = options;
  let active = false;

  return async () => {
    const before = current()?.history?.start;

    if (active || !before || signal.aborted) return;

    const readGeneration = generation();

    active = true;
    loading(true);
    error('');

    try {
      await readHistoryPage(options, before, readGeneration);
    } finally {
      active = false;
      if (!signal.aborted) loading(false);
    }
  };
}
