import { useCallback, useEffect, useRef, useState } from 'react';
import { api, eventsUrl, type Snapshot, type SnapshotEvent } from '../api.js';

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

export function useSession(id: string) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState('');
  const [connection, setConnection] = useState<'connecting' | 'live' | 'reconnecting'>(
    'connecting',
  );
  const reload = useRef<() => Promise<void>>(async () => {});
  const refresh = useCallback(() => reload.current(), []);
  useEffect(() => {
    let disposed = false;
    let sequence = -1;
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
    const read = async () => {
      if (disposed) return;
      if (refreshing) {
        pendingRead = true;
        return;
      }
      refreshing = true;
      const readGeneration = generation;
      try {
        const result = await api.snapshot(id, controller.signal);
        if (!currentRead(readGeneration) || result.sequence < sequence) return;
        sequence = result.sequence;
        setSnapshot(result);
        setError('');
      } catch (reason) {
        if (currentRead(readGeneration)) setError(failureMessage(reason as Error));
      } finally {
        finishRead();
      }
    };
    reload.current = read;
    const connect = () => {
      if (disposed) return;
      const current = new WebSocket(eventsUrl(id));
      socket = current;
      current.onopen = () => {
        if (disposed || socket !== current) return;
        generation++;
        sequence = -1;
        delay = 1000;
        setConnection('live');
        void read();
      };
      current.onmessage = (message: MessageEvent<string>) => {
        if (disposed || socket !== current) return;
        try {
          const event = parseEvent(message.data, id);
          if (!event) return;
          const action = sequenceAction(sequence, event);
          if (action === 'refetch') {
            void read();
            return;
          }
          if (action === 'ignore' || event.type === 'resync') return;
          sequence = event.sequence;
          setSnapshot(event);
          setError('');
        } catch {
          setError('Could not read a live update. Reloading the conversation.');
          void read();
        }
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
  }, [id]);
  return { snapshot, error, connection, refresh };
}
