import { Plus, X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

import type { BrowserStatus } from '../../shared/browser.ts';

import { browserApi } from '../browserApi.ts';
import { useBrowserViewer } from '../hooks/useBrowserViewer.ts';
import type { BrowserView } from '../hooks/browserViewer.ts';

import { Action, SidebarActionsContext } from './actions.tsx';
import { BrowserViewport } from './browserViewport.tsx';
import { BrowserRecovery } from './browserRecovery.tsx';

const statusLabels: Record<BrowserStatus, string> = {
  'not-started': 'Not started',
  starting: 'Starting browser',
  watching: 'Shared browser',
  uncertain: 'Browser action outcome uncertain',
  unsupported: 'Browser unavailable on this host',
  crashed: 'Browser crashed',
  ended: 'Browser ended',
};

function returnBrowserFocus(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'Escape' || !event.shiftKey) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.target instanceof HTMLElement) event.target.blur();
  document.getElementById('hide-browser-button')?.focus();
}

function browserStatusLabel(view: BrowserView) {
  const status = view.state?.status;
  if (view.state?.unavailableReason === 'capacity') return 'Browser capacity reached';
  if (view.connection === 'reconnecting') return 'Reconnecting viewer · bot was not stopped';
  if (view.connection === 'hidden') return 'Viewer hidden · capture paused';
  return status ? statusLabels[status] : 'Connecting viewer';
}

function BrowserStatusNotes({ view }: { view: BrowserView }) {
  const status = view.state?.status;
  const capacity = view.state?.unavailableReason === 'capacity';

  return (
    <>
      {status === 'not-started' && (
        <p className="mt-2 text-muted">Open a tab or ask this bot to browse a website.</p>
      )}
      {status === 'starting' && <p className="mt-2 text-muted">Starting the shared browser.</p>}
      {capacity && (
        <p className="mt-2 text-muted">
          Two browser sessions are active. End an unused runtime, then ask this bot to browse again.
          No browser action started.
        </p>
      )}
      {status === 'unsupported' && !capacity && (
        <p className="mt-2 text-muted">
          The host needs Linux browser sandbox and isolated network prerequisites. Ask the host
          administrator to check browser support.
        </p>
      )}
      <BrowserRecoveryNotes status={status} />
    </>
  );
}

function BrowserRecoveryNotes({ status }: { status: BrowserStatus | undefined }) {
  return (
    <>
      {status === 'uncertain' && (
        <p className="mt-2 text-warning">
          Do not repeat the action. Use End runtime before recovery. Stop does not undo a completed
          action.
        </p>
      )}
      {status === 'crashed' && (
        <p className="mt-2 text-muted">
          The browser stopped unexpectedly. Check the conversation before starting another task.
        </p>
      )}
      {status === 'ended' && (
        <p className="mt-2 text-muted">
          This browser session has ended. A new browser will not restore its sign-in.
        </p>
      )}
    </>
  );
}

function BrowserStatusMessage({ view }: { view: BrowserView }) {
  const watchingLive =
    view.state?.status === 'watching' &&
    view.frame &&
    view.connection === 'connected' &&
    !view.error;

  return (
    <div className={watchingLive ? 'sr-only' : 'shrink-0 px-3 py-2 text-sm'}>
      <p role="status" className="font-medium">
        {browserStatusLabel(view)}
      </p>
      <BrowserStatusNotes view={view} />
      {view.error && (
        <p role="alert" className="mt-2 text-error">
          {view.error}
        </p>
      )}
    </div>
  );
}

function BrowserRuntimeAction({ sessionId, view }: { sessionId: string; view: BrowserView }) {
  const state = view.state;
  return (
    <>
      {state?.generation &&
        state.browserId &&
        ['uncertain', 'unsupported', 'crashed'].includes(state.status) && (
          <BrowserRecovery
            sessionId={sessionId}
            scope={{ generation: state.generation, browserId: state.browserId }}
          />
        )}
    </>
  );
}

type Viewer = ReturnType<typeof useBrowserViewer>['viewer'];
type ViewedTab = NonNullable<BrowserView['state']>['tabs'][number];

function BrowserTabSelect({ view, viewer }: { view: BrowserView; viewer: Viewer }) {
  if (!view.state?.tabs.length) return null;

  return (
    <select
      aria-label="Viewed browser tab"
      className="min-h-11 min-w-0 flex-1 bg-base-100 px-3 text-sm text-base-content focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
      value={view.targetId}
      disabled={view.connection !== 'connected'}
      onChange={(event) => viewer.select(event.target.value)}
    >
      {view.state.tabs.map((candidate) => (
        <option key={candidate.targetId} value={candidate.targetId}>
          {candidate.title || candidate.url || 'Untitled tab'}
        </option>
      ))}
    </select>
  );
}

function BrowserTabs({
  sessionId,
  view,
  viewer,
  openLink,
  linkError,
}: {
  sessionId: string;
  view: BrowserView;
  viewer: Viewer;
  openLink: (url: string) => void;
  linkError?: string;
}) {
  const [closing, setClosing] = useState(false);
  const [error, setError] = useState('');
  const { state, targetId, connection } = view;
  if (!state || !['not-started', 'watching', 'ended'].includes(state.status)) return null;

  const close = async () => {
    if (!state.generation || !state.browserId || !targetId || closing) return;
    setClosing(true);
    setError('');
    try {
      await browserApi.closeTab(sessionId, {
        generation: state.generation,
        browserId: state.browserId,
        targetId,
      });
    } catch {
      setError('Could not close the shared browser tab.');
    } finally {
      setClosing(false);
    }
  };

  const message = error || linkError;

  return (
    <div className="shrink-0 border-b border-base-content/15">
      {state.tabs.length > 0 && (
        <div className="flex items-center">
          <BrowserTabSelect view={view} viewer={viewer} />
          <Action
            label="Close current tab"
            icon={X}
            disabled={connection !== 'connected' || !targetId || closing}
            onClick={() => void close()}
          />
        </div>
      )}
      <form
        className="flex items-center gap-1 px-2"
        onSubmit={(event) => {
          event.preventDefault();
          const address = new FormData(event.currentTarget).get('address');
          if (typeof address !== 'string' || !address.trim()) return;
          const url = address.trim();
          setError('');
          openLink(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`);
        }}
      >
        <input
          name="address"
          aria-label="New tab address"
          placeholder="Enter an address"
          required
          className="min-h-11 min-w-0 flex-1 rounded-md bg-base-200 px-3 text-sm"
        />
        <Action label="Open new tab" icon={Plus} type="submit" />
      </form>
      {message && (
        <p role="alert" className="px-3 py-1 text-sm text-error">
          {message}
        </p>
      )}
    </div>
  );
}

function BrowserImage({
  view,
  viewer,
  tab,
  enabled,
}: {
  view: BrowserView;
  viewer: Viewer;
  tab: ViewedTab | undefined;
  enabled: boolean;
}) {
  if (view.frame)
    return (
      <BrowserViewport viewer={viewer} frame={view.frame} dialog={tab?.dialog} enabled={enabled} />
    );
  if (
    !tab ||
    !view.state?.browserId ||
    ['ended', 'crashed', 'unsupported'].includes(view.state.status)
  )
    return null;

  return <p className="px-4 py-8 text-sm text-muted">Waiting for the current tab image…</p>;
}

function BrowserImageStatus({ view, tab }: { view: BrowserView; tab: ViewedTab | undefined }) {
  const loading = view.connection === 'connected' && tab?.loading;
  const stale =
    !!view.frame && (!view.liveFrame || view.connection !== 'connected' || view.age > 3000);

  return (
    <>
      {loading && (
        <p role="status" className="px-3 py-1 text-xs text-muted">
          Loading page…
        </p>
      )}
      {stale && (
        <p role="status" className="shrink-0 px-3 py-2 text-sm text-warning">
          Stale image · {Math.floor(view.age / 1000)} seconds since last update. Page input is
          disabled.
          {tab?.dialog && ' Dialog decisions remain available.'}
        </p>
      )}
    </>
  );
}

export function BrowserPanel({
  sessionId,
  linkTarget,
  openLink,
  linkError,
  renderHeader,
}: {
  sessionId: string;
  linkTarget?: string;
  openLink: (url: string) => void;
  linkError?: string;
  renderHeader: (controls: ReactNode) => ReactNode;
}) {
  const { view, viewer } = useBrowserViewer(sessionId);
  const tab = view.state?.tabs.find((candidate) => candidate.targetId === view.targetId);
  const enabled = viewer.canEdit();
  const selectedLink = useRef<string>(undefined);

  useEffect(() => {
    if (linkTarget) viewer.refreshAfterOpen();
  }, [linkTarget, viewer]);

  useEffect(() => {
    if (
      linkTarget &&
      selectedLink.current !== linkTarget &&
      view.connection === 'connected' &&
      view.state?.tabs.some((candidate) => candidate.targetId === linkTarget)
    ) {
      selectedLink.current = linkTarget;
      viewer.select(linkTarget);
    }
  }, [linkTarget, view.connection, view.state, viewer]);

  return (
    <SidebarActionsContext value={true}>
      {renderHeader(<BrowserRuntimeAction sessionId={sessionId} view={view} />)}
      <section
        id="browser-panel"
        aria-label="Browser viewport"
        onKeyDownCapture={returnBrowserFocus}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto"
      >
        <BrowserStatusMessage view={view} />
        <BrowserTabs
          sessionId={sessionId}
          view={view}
          viewer={viewer}
          openLink={openLink}
          linkError={linkError}
        />
        <BrowserImageStatus view={view} tab={tab} />
        <BrowserImage view={view} viewer={viewer} tab={tab} enabled={enabled} />
      </section>
    </SidebarActionsContext>
  );
}
