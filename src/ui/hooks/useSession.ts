import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

import { api, eventsUrl } from '../api.ts';
import { type Snapshot, type SnapshotEvent } from '../apiTypes.ts';

/**
 * Decide whether an event is safe to apply or needs a full snapshot read.
 * @param current - Last applied sequence number.
 * @param event - Incoming semantic update or resync invalidation.
 * @returns Apply for snapshots or consecutive updates, ignore for stale updates,
 * or refetch when a sequence gap or invalidation requires a snapshot.
 */
export function sequenceAction(
  current: number,
  event: SnapshotEvent,
): 'ignore' | 'apply' | 'refetch' {
  if (event.type === 'snapshot') return 'apply';

  if (event.sequence <= current) return 'ignore';

  return event.type !== 'resync' && event.sequence === current + 1 ? 'apply' : 'refetch';
}

function parseEvent(text: string, id: string): SnapshotEvent | null {
  const event = JSON.parse(text) as SnapshotEvent;

  if (event.session_id && event.session_id !== id) return null;

  if (event.type !== 'snapshot' && event.type !== 'change' && event.type !== 'resync') return null;

  return event;
}

function failureMessage(reason: Error | string): string {
  return reason instanceof Error ? reason.message : reason;
}

interface SessionUpdates {
  sequence: number;
  read: () => Promise<void>;
  setSnapshot: (snapshot: Snapshot) => void;
  setError: (error: string) => void;
}

function receiveSessionEvent(text: string, id: string, updates: SessionUpdates): void {
  try {
    const event = parseEvent(text, id);

    if (!event) return;

    const action = sequenceAction(updates.sequence, event);

    if (action === 'refetch') {
      void updates.read();

      return;
    }

    if (action === 'ignore' || event.type === 'resync') return;

    updates.sequence = event.sequence;
    updates.setSnapshot(event);
    updates.setError('');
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
}

function subscribeSession(
  id: string,
  setters: SessionSetters,
  reload: RefObject<() => Promise<void>>,
) {
  const { setSnapshot, setError, setConnection } = setters;
  let disposed = false;
  const updates: SessionUpdates = { sequence: -1, read, setSnapshot, setError };
  let generation = 0;
  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = 1000;
  let refreshing = false;
  let pendingRead = false;
  const controller = new AbortController();
  setSnapshot(null);
  setError('');
  setConnection('connecting');

  const finishRead = () => {
    refreshing = false;

    if (pendingRead && !disposed) {
      pendingRead = false;
      void read();
    }
  };
  const currentRead = (readGeneration: number) => !disposed && readGeneration === generation;

  async function read() {
    if (disposed) return;

    if (refreshing) {
      pendingRead = true;

      return;
    }

    refreshing = true;

    const readGeneration = generation;

    try {
      const result = await api.snapshot(id, controller.signal);

      if (!currentRead(readGeneration) || result.sequence < updates.sequence) return;

      updates.sequence = result.sequence;
      setSnapshot(result);
      setError('');
    } catch (reason) {
      if (currentRead(readGeneration)) setError(failureMessage(reason as Error));
    } finally {
      finishRead();
    }
  }

  reload.current = read;

  const connect = () => {
    if (disposed) return;

    const current = new WebSocket(eventsUrl(id));
    socket = current;
    current.onopen = () => {
      if (disposed || socket !== current) return;

      generation++;
      updates.sequence = -1;
      delay = 1000;
      setConnection('live');
      void read();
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
  void read();
  connect();

  return () => {
    disposed = true;
    controller.abort();
    clearTimeout(timer);
    socket?.close();
    reload.current = async () => {};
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

  /**
   * Read the latest snapshot, coalescing requests while a read is active.
   * @returns Resolves immediately if a read is active and schedules another read;
   * otherwise resolves after this read attempt. Read failures update error state.
   */
  const refresh = useCallback(() => reload.current(), []);

  useEffect(() => subscribeSession(id, { setSnapshot, setError, setConnection }, reload), [id]);

  return { snapshot, error, connection, refresh };
}
