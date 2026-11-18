import { useEffect, useState } from 'react';

import { browserApi } from '../browserApi.ts';

export function BackgroundBrowserStatus({ sessionId }: { sessionId: string }) {
  const [sessions, setSessions] = useState<Array<string>>([]);

  useEffect(() => {
    const request = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (document.hidden || pending) return;
      pending = true;
      try {
        const result = await browserApi.status(request.signal);
        if (!request.signal.aborted) setSessions(result.sessions);
      } catch {
        if (!request.signal.aborted) setSessions([]);
      } finally {
        pending = false;
      }
    };

    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      request.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  const count = sessions.filter((id) => id !== sessionId).length;
  if (!count) return null;

  return (
    <p role="status" className="self-center text-right text-xs text-muted">
      {count === 1 ? '1 background browser active' : `${count} background browsers active`}
    </p>
  );
}
