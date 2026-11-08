import { useCallback, useEffect, useRef } from 'react';

/** Keep storage work off input events; flush the latest edit before leaving its resource. */
export function useDraftPersistence(key: string | null) {
  const pending = useRef<(() => boolean) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    const write = pending.current;
    pending.current = null;
    return write?.();
  }, []);

  useEffect(() => {
    const hide = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', hide);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', hide);
      flush();
    };
  }, [key, flush]);

  const schedule = (write: (() => boolean) | null) => {
    if (timer.current !== null) clearTimeout(timer.current);
    pending.current = write;
    timer.current = write ? setTimeout(flush, 250) : null;
  };

  return { schedule, flush };
}
