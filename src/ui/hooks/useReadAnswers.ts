import { useEffect } from 'react';

import { useChatError } from '../components/chatError.tsx';
import { api } from '../api.ts';

/** Acknowledge displayed answers only while this conversation is visible and focused. */
export function useReadAnswers(
  id: string,
  turnIds: Array<string> | undefined,
  enabled: boolean,
  onRead?: () => void,
) {
  const reportError = useChatError();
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

        if (!disposed) onRead?.();
      } catch {
        if (!disposed)
          reportError?.('Could not mark answers as read. Reopen the conversation to retry.');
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
  }, [id, key, enabled, onRead, reportError]);
}
