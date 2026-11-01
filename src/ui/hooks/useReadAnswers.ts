import { useEffect, useState } from 'react';

import { api } from '../api.js';

/** Acknowledge displayed answers only while this conversation is visible and focused. */
export function useReadAnswers(
  id: string,
  turnIds: Array<string> | undefined,
  enabled: boolean,
  onRead?: () => void,
) {
  const [error, setError] = useState('');
  const key = JSON.stringify(turnIds ?? []);

  useEffect(() => {
    const ids = JSON.parse(key) as Array<string>;

    if (!enabled || !ids.length) return;

    let disposed = false;
    let pending = false;
    let acknowledged = false;

    const read = async () => {
      if (disposed || pending || acknowledged) return;

      pending = true;

      try {
        await api.readAnswers(id, ids);
        acknowledged = true;

        if (!disposed) {
          setError('');
          onRead?.();
        }
      } catch {
        if (!disposed)
          setError('Could not mark answers as read. Reopen the conversation to retry.');
      } finally {
        pending = false;
      }
    };
    const acknowledge = () => {
      if (!document.hidden && document.hasFocus()) void read();
    };

    acknowledge();
    window.addEventListener('focus', acknowledge);
    document.addEventListener('visibilitychange', acknowledge);

    return () => {
      disposed = true;
      window.removeEventListener('focus', acknowledge);
      document.removeEventListener('visibilitychange', acknowledge);
    };
  }, [id, key, enabled, onRead]);

  return error;
}
