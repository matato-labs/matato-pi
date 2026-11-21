import { CircleAlert, X } from 'lucide-react';
import { useEffect, useId, useState, type KeyboardEvent, type ReactNode } from 'react';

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
  uncertain: 'Browser paused. Action not confirmed. Check the website before trying again.',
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
        <p className="mt-2 text-muted">Ask this bot to browse a website.</p>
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

function BrowserWarning() {
  const [display, setDisplay] = useState<'timed' | 'closed' | 'open'>('timed');
  const id = useId();
  const open = display !== 'closed';

  useEffect(() => {
    const timer = setTimeout(
      () => setDisplay((current) => (current === 'timed' ? 'closed' : current)),
      8000,
    );
    return () => clearTimeout(timer);
  }, []);

  return (
    <div className="relative flex items-center gap-2 px-3">
      <Action
        label="Browser paused"
        icon={CircleAlert}
        iconOnly={false}
        className="bg-warning/10 text-warning"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setDisplay(open ? 'closed' : 'open')}
      />
      <span aria-hidden="true" className="font-medium text-warning min-[900px]:hidden">
        Browser paused
      </span>
      <div
        id={id}
        aria-hidden={!open}
        className={`pointer-events-none absolute inset-x-3 top-full z-10 mt-2 ml-auto w-fit rounded-md bg-base-200 p-3 text-sm shadow-md motion-safe:transition-opacity ${open ? 'opacity-100' : 'opacity-0'}`}
      >
        <p className="font-semibold">Action not confirmed</p>
        <p className="mt-0.5 text-muted">Check the website before trying again.</p>
      </div>
    </div>
  );
}

function BrowserStatusMessage({ view }: { view: BrowserView }) {
  const watchingLive =
    view.state?.status === 'watching' &&
    view.frame &&
    view.connection === 'connected' &&
    !view.error;

  const uncertain = view.state?.status === 'uncertain';

  return (
    <div className={watchingLive ? 'sr-only' : 'shrink-0 py-2 text-sm'}>
      <div className="px-3">
        <p role="status" className={uncertain ? 'sr-only' : 'font-medium'}>
          {browserStatusLabel(view)}
        </p>
        <BrowserStatusNotes view={view} />
      </div>
      {uncertain && <BrowserWarning key={view.state?.browserId} />}
      {view.error && (
        <p role="alert" className="mt-2 px-3 text-error">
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

function navigateTabs(event: KeyboardEvent<HTMLDivElement>) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const tabs = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]:not(:disabled)'),
  );
  const index = tabs.findIndex((tab) => tab === event.target);
  if (index < 0) return;

  event.preventDefault();
  const offset = event.key === 'ArrowLeft' ? -1 : 1;
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? tabs.length - 1
        : (index + offset + tabs.length) % tabs.length;
  tabs[next]?.focus();
  tabs[next]?.click();
}

function BrowserTabs({
  sessionId,
  view,
  viewer,
  id,
  setError,
}: {
  sessionId: string;
  view: BrowserView;
  viewer: Viewer;
  id: string;
  setError: (message: string) => void;
}) {
  const [closing, setClosing] = useState(false);
  const { state } = view;

  async function close(targetId: string) {
    if (closing || !viewer.canEdit() || !state?.generation || !state.browserId) return;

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
  }

  return (
    <div
      role="tablist"
      aria-label="Shared browser tabs"
      className="flex min-w-0 flex-1 overflow-x-auto px-1.5"
      onKeyDownCapture={returnBrowserFocus}
      onKeyDown={navigateTabs}
    >
      {state?.tabs.map((tab) => {
        const selected = tab.targetId === view.targetId;
        const label = tab.title || tab.url || 'Untitled tab';

        return (
          <div
            key={tab.targetId}
            data-selected={selected}
            className="flex max-w-48 shrink-0 data-[selected=true]:shadow-[inset_0_-2px_currentColor]"
          >
            <button
              id={`${id}-${tab.targetId}`}
              type="button"
              role="tab"
              aria-controls={id}
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              title={label}
              disabled={view.connection !== 'connected'}
              onClick={() => {
                if (!selected) viewer.select(tab.targetId);
              }}
              className="min-h-11 min-w-0 truncate pl-3 text-sm text-muted hover:bg-base-content/5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary disabled:opacity-60 aria-selected:font-semibold aria-selected:text-base-content"
            >
              {label}
            </button>
            <Action
              label={`Close tab: ${label}`}
              icon={X}
              iconOnly
              title={`Close tab: ${label}`}
              disabled={!viewer.canEdit() || closing}
              onClick={() => void close(tab.targetId)}
            />
          </div>
        );
      })}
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
  renderHeader,
}: {
  sessionId: string;
  renderHeader: (controls: ReactNode) => ReactNode;
}) {
  const { view, viewer } = useBrowserViewer(sessionId);
  const tab = view.state?.tabs.find((candidate) => candidate.targetId === view.targetId);
  const enabled = viewer.canEdit();
  const id = useId();
  const [error, setError] = useState('');
  const showTabs =
    !!view.state?.tabs.length && ['not-started', 'watching', 'ended'].includes(view.state.status);

  return (
    <SidebarActionsContext value={true}>
      {renderHeader(
        <>
          {showTabs && (
            <BrowserTabs
              sessionId={sessionId}
              view={view}
              viewer={viewer}
              id={id}
              setError={setError}
            />
          )}
          <BrowserRuntimeAction sessionId={sessionId} view={view} />
        </>,
      )}
      <section
        id="browser-panel"
        aria-label="Browser viewport"
        onKeyDownCapture={returnBrowserFocus}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto"
      >
        {error && (
          <p role="alert" className="px-3 py-1 text-sm text-error">
            {error}
          </p>
        )}
        <div
          id={id}
          role={showTabs ? 'tabpanel' : undefined}
          aria-labelledby={showTabs && tab ? `${id}-${tab.targetId}` : undefined}
          className="flex flex-1 flex-col"
        >
          <BrowserStatusMessage view={view} />
          <BrowserImageStatus view={view} tab={tab} />
          <BrowserImage view={view} viewer={viewer} tab={tab} enabled={enabled} />
        </div>
      </section>
    </SidebarActionsContext>
  );
}
