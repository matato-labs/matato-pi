import { useCallback, useEffect, useRef, useState } from 'react';

import type { Snapshot } from '../apiTypes.ts';
import { subscribeSession, type ConnectionState } from './sessionSubscription.ts';

export { sequenceAction } from '../../shared/sessionProtocol.ts';

/** Keep a bounded conversation history synchronized through one reconnecting WebSocket. */
export function useSession(id: string) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState('');
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const reload = useRef<() => Promise<void>>(async () => {});
  const older = useRef<() => Promise<void>>(async () => {});
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const loadOlder = useCallback(() => older.current(), []);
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
