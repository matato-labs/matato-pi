import { useCallback, useEffect, useRef, useState } from 'react';

import type { Snapshot } from '../apiTypes.ts';
import { useChatError } from '../components/chatError.tsx';
import { subscribeSession, type ConnectionState } from './sessionSubscription.ts';

export { sequenceAction } from '../../shared/sessionProtocol.ts';

/** Keep a bounded conversation history synchronized through one reconnecting WebSocket. */
export function useSession(id: string) {
  const reportError = useChatError();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState('');
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const reload = useRef<() => Promise<void>>(async () => {});
  const older = useRef<() => Promise<void>>(async () => {});
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const loadOlder = useCallback(() => older.current(), []);
  const refresh = useCallback(() => reload.current(), []);

  useEffect(() => {
    let loaded = false;
    return subscribeSession(
      id,
      {
        reportError: (message) => reportError?.(message),
        setSnapshot: (next) => {
          loaded = !!next;
          setSnapshot(next);
        },
        setError: (message) => {
          setError(message);
          if (loaded && message) reportError?.(message);
        },
        setHistoryError: (message) => {
          setHistoryError(message);
          if (message) reportError?.(message);
        },
        setConnection,
        setLoadingOlder,
      },
      reload,
      older,
    );
  }, [id, reportError]);

  return { snapshot, error, connection, refresh, loadOlder, loadingOlder, historyError };
}
