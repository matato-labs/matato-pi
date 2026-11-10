import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

import { api, eventsUrl } from '../api.ts';
import { type Snapshot, type SnapshotEvent } from '../apiTypes.ts';
import { applySessionChange, sequenceAction } from '../../shared/sessionProtocol.ts';
import { parseSessionEvent } from '../../shared/sessionValidation.ts';
import { historyReader } from './sessionHistory.ts';

export { sequenceAction } from '../../shared/sessionProtocol.ts';

function failureMessage(reason: Error | string): string {
  return reason instanceof Error ? reason.message : reason;
}

interface SessionUpdates {
  sequence: number;
  requiredSequence: number;
  historySequence: number;
  snapshot: Snapshot | null;
  pending: Map<number, Extract<SnapshotEvent, { type: 'change' }>>;
  pendingBytes: number;
  read: () => Promise<void>;
  setSnapshot: (snapshot: Snapshot) => void;
  setError: (error: string) => void;
}

function bufferChange(
  event: Extract<SnapshotEvent, { type: 'change' }>,
  updates: SessionUpdates,
): void {
  if (updates.pending.has(event.sequence)) return;

  const bytes = new TextEncoder().encode(JSON.stringify(event)).length;

  if (updates.pending.size >= 128 || updates.pendingBytes + bytes > 2_097_152) {
    updates.pending.clear();
    updates.pendingBytes = 0;

    return;
  }

  updates.pending.set(event.sequence, event);
  updates.pendingBytes += bytes;
}

function installBaseline(baseline: Snapshot, updates: SessionUpdates): boolean {
  let snapshot = baseline;

  for (const event of [...updates.pending.values()].sort((a, b) => a.sequence - b.sequence)) {
    if (event.sequence <= snapshot.sequence) continue;
    if (event.sequence !== snapshot.sequence + 1) return false;

    snapshot = applySessionChange(snapshot, event);
  }

  if (snapshot.sequence < updates.requiredSequence) return false;

  if (snapshot.sequence === updates.snapshot?.sequence) snapshot = updates.snapshot;
  else updates.historySequence = snapshot.sequence;

  updates.pending.clear();
  updates.pendingBytes = 0;
  updates.sequence = snapshot.sequence;
  updates.snapshot = snapshot;
  updates.setSnapshot(snapshot);
  updates.setError('');

  return true;
}

function needsRecovery(
  action: ReturnType<typeof sequenceAction>,
  updates: SessionUpdates,
): boolean {
  return (
    action === 'refetch' || updates.pending.size > 0 || updates.requiredSequence > updates.sequence
  );
}

function requestRecovery(event: SnapshotEvent, updates: SessionUpdates): void {
  updates.requiredSequence = Math.max(updates.requiredSequence, event.sequence);
  updates.historySequence = Math.max(updates.historySequence, event.sequence);
  if (event.type === 'change') bufferChange(event, updates);
  void updates.read();
}

function handleSessionEvent(event: SnapshotEvent, updates: SessionUpdates): void {
  const action = sequenceAction(updates.sequence, event);

  if (action === 'ignore') return;

  if (event.type === 'snapshot') {
    if (!installBaseline(event, updates)) void updates.read();

    return;
  }

  if (needsRecovery(action, updates)) {
    requestRecovery(event, updates);

    return;
  }

  if (event.type !== 'change' || !updates.snapshot) return;

  const snapshot = applySessionChange(updates.snapshot, event);

  // shortcut: only partial-only changes permit stale pages; broaden with a protocol history revision.
  if (Object.keys(event.change).some((key) => key !== 'partial'))
    updates.historySequence = event.sequence;

  updates.sequence = snapshot.sequence;
  updates.snapshot = snapshot;
  updates.setSnapshot(snapshot);
  updates.setError('');
}

function receiveSessionEvent(text: string, id: string, updates: SessionUpdates): void {
  try {
    const event = parseSessionEvent(text, id);

    if (!event) return;

    handleSessionEvent(event, updates);
  } catch {
    updates.setError('Could not read a live update. Reloading the conversation.');
    void updates.read();
  }
}

type ConnectionState = 'connecting' | 'live' | 'reconnecting';

interface SessionSetters {
  setSnapshot: (snapshot: Snapshot | null) => void;
  setError: (error: string) => void;
  setConnection: (connection: ConnectionState) => void;
  setLoadingOlder: (loading: boolean) => void;
  setHistoryError: (error: string) => void;
}

function createSessionReader(
  id: string,
  updates: SessionUpdates,
  signal: AbortSignal,
  generation: () => number | null,
): () => Promise<void> {
  let refreshing = false;
  let pendingRead = false;
  const currentRead = (readGeneration: number, result: Snapshot) =>
    generation() === readGeneration && result.sequence >= updates.sequence;

  return async function read() {
    const readGeneration = generation();

    if (readGeneration === null) return;

    if (refreshing) {
      pendingRead = true;

      return;
    }

    refreshing = true;

    try {
      const result = await api.snapshot(id, signal);

      if (!currentRead(readGeneration, result)) return;

      pendingRead = !installBaseline(result, updates);
    } catch (reason) {
      if (generation() === readGeneration) updates.setError(failureMessage(reason as Error));
    } finally {
      refreshing = false;

      if (pendingRead && generation() !== null) {
        pendingRead = false;
        void read();
      }
    }
  };
}

function createHistoryReader(
  id: string,
  updates: SessionUpdates,
  setters: SessionSetters,
  lifetime: { signal: AbortSignal; generation: () => number },
): () => Promise<void> {
  return historyReader({
    id,
    ...lifetime,
    current: () => updates.snapshot,
    minimumSequence: () => updates.historySequence,
    install: (next) => {
      updates.snapshot = next;
      setters.setSnapshot(next);
    },
    loading: setters.setLoadingOlder,
    error: setters.setHistoryError,
  });
}

function resetSessionBaseline(updates: SessionUpdates): void {
  updates.historySequence = -1;
  updates.sequence = -1;
  updates.requiredSequence = -1;
  updates.snapshot = null;
  updates.pending.clear();
  updates.pendingBytes = 0;
}

function subscribeSession(
  id: string,
  setters: SessionSetters,
  reload: RefObject<() => Promise<void>>,
  older: RefObject<() => Promise<void>>,
) {
  const { setSnapshot, setError, setConnection } = setters;
  let disposed = false;
  const updates: SessionUpdates = {
    sequence: -1,
    requiredSequence: -1,
    historySequence: -1,
    snapshot: null,
    pending: new Map(),
    pendingBytes: 0,
    read: async () => {},
    setSnapshot,
    setError,
  };
  let generation = 0;
  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = 1000;
  const controller = new AbortController();

  updates.read = createSessionReader(id, updates, controller.signal, () =>
    disposed ? null : generation,
  );

  let historyController = new AbortController();

  const resetHistory = () => {
    historyController.abort();
    historyController = new AbortController();
    older.current = createHistoryReader(id, updates, setters, {
      signal: AbortSignal.any([controller.signal, historyController.signal]),
      generation: () => generation,
    });
    setters.setLoadingOlder(false);
    setters.setHistoryError('');
  };

  resetHistory();
  reload.current = updates.read;
  setSnapshot(null);
  setError('');
  setConnection('connecting');

  const connect = () => {
    if (disposed) return;

    const current = new WebSocket(eventsUrl(id));
    socket = current;
    current.onopen = () => {
      if (disposed || socket !== current) return;

      generation++;
      resetHistory();
      resetSessionBaseline(updates);
      delay = 1000;
      setConnection('live');
      void updates.read();
    };
    current.onmessage = (message: MessageEvent<string>) => {
      if (disposed || socket !== current) return;

      receiveSessionEvent(message.data, id, updates);
    };
    current.onclose = () => {
      if (disposed || socket !== current) return;

      setConnection('reconnecting');
      timer = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 10000);
    };
    current.onerror = () => current.close();
  };
  void updates.read();
  connect();

  return () => {
    disposed = true;
    controller.abort();
    clearTimeout(timer);
    socket?.close();
    reload.current = async () => {};
    older.current = async () => {};
  };
}

/**
 * Keep a conversation snapshot synchronized over HTTP and reconnecting WebSockets.
 * @param id - Conversation ID to subscribe to.
 * @returns Snapshot, read error, connection state, and an asynchronous refresh callback.
 */
export function useSession(id: string) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState('');
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const reload = useRef<() => Promise<void>>(async () => {});
  const older = useRef<() => Promise<void>>(async () => {});
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const loadOlder = useCallback(() => older.current(), []);

  /**
   * Read the latest snapshot, coalescing requests while a read is active.
   * @returns Resolves immediately if a read is active and schedules another read;
   * otherwise resolves after this read attempt. Read failures update error state.
   */
  const refresh = useCallback(() => reload.current(), []);

  useEffect(
    () =>
      subscribeSession(
        id,
        { setSnapshot, setError, setConnection, setLoadingOlder, setHistoryError },
        reload,
        older,
      ),
    [id],
  );

  return { snapshot, error, connection, refresh, loadOlder, loadingOlder, historyError };
}
