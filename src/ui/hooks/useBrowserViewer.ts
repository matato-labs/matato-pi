import { useEffect, useMemo, useSyncExternalStore } from 'react';

import { BrowserViewer } from './browserViewer.ts';

export function useBrowserViewer(sessionId: string) {
  const viewer = useMemo(() => new BrowserViewer(sessionId), [sessionId]);
  const view = useSyncExternalStore(viewer.subscribe, viewer.snapshot);

  useEffect(() => {
    viewer.start();
    return viewer.stop;
  }, [viewer]);

  return { viewer, view };
}
