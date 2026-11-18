import { Hand, Undo2 } from 'lucide-react';
import type { KeyboardEvent, ReactNode } from 'react';

import type { BrowserStatus } from '../../shared/browser.ts';

import { useBrowserViewer } from '../hooks/useBrowserViewer.ts';
import type { BrowserView } from '../hooks/browserViewer.ts';

import { Action, SidebarActionsContext } from './actions.tsx';
import { BrowserViewport } from './browserViewport.tsx';
import { BrowserRecovery } from './browserRecovery.tsx';

const statusLabels: Record<BrowserStatus, string> = {
  'not-started': 'Not started',
  starting: 'Starting browser',
  watching: 'Watching',
  'waiting-for-control': 'Waiting for a safe control handoff',
  'human-control': 'Human control · bot browser tools paused',
  disconnected: 'Human viewer disconnected · bot remains paused',
  returning: 'Returning control to bot',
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
  document.getElementById('utility-browser-tab')?.focus();
}

function BrowserStatusMessage({ view }: { view: BrowserView }) {
  const status = view.state?.status;
  let label =
    view.connection === 'reconnecting'
      ? 'Reconnecting viewer · bot was not stopped'
      : view.connection === 'hidden'
        ? 'Viewer hidden · capture paused'
        : status
          ? statusLabels[status]
          : 'Connecting viewer';
  if (view.state?.unavailableReason === 'capacity') label = 'Browser capacity reached';
  if (status === 'human-control' && view.connection === 'connected')
    label = `${view.controller ? 'You control' : 'Another viewer controls'} · bot browser tools paused`;

  return (
    <div
      className={
        status === 'watching' && view.frame && view.connection === 'connected' && !view.error
          ? 'sr-only'
          : 'shrink-0 px-3 py-2 text-sm'
      }
    >
      <p role="status" className="font-medium">
        {label}
      </p>
      {status === 'not-started' && (
        <p className="mt-2 text-muted">Ask this bot to browse a website.</p>
      )}
      {status === 'starting' && (
        <p className="mt-2 text-muted">
          The bot is opening its browser. This viewer does not start a browser.
        </p>
      )}
      {view.state?.unavailableReason === 'capacity' && (
        <p className="mt-2 text-muted">
          Two browser sessions are active. End an unused runtime, then ask this bot to browse again.
          No browser action started.
        </p>
      )}
      {status === 'unsupported' && view.state?.unavailableReason !== 'capacity' && (
        <p className="mt-2 text-muted">
          The host needs Linux browser sandbox and isolated network prerequisites. Ask the host
          administrator to check browser support.
        </p>
      )}
      {status === 'uncertain' && (
        <p className="mt-2 text-warning">
          Do not repeat the action. Use End runtime below before recovery. Stop does not undo a
          completed action.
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
      {(status === 'human-control' || status === 'disconnected') && (
        <p className="mt-2 text-warning">
          Leave credential forms before returning control. The bot can use your sign-in and read
          data left on the page. Losing the viewer does not resume the bot.
        </p>
      )}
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
        [
          'watching',
          'human-control',
          'uncertain',
          'disconnected',
          'unsupported',
          'crashed',
        ].includes(state.status) && (
          <BrowserRecovery
            sessionId={sessionId}
            scope={{ generation: state.generation, browserId: state.browserId }}
          />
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
  const stale =
    !!view.frame && (!view.liveFrame || view.connection !== 'connected' || view.age > 3000);
  const enabled = viewer.canEdit();
  const returning = view.controller || viewer.canReturn();

  return (
    <SidebarActionsContext value={true}>
      {renderHeader(
        <>
          <span title={tab?.url} className="flex-1 truncate text-xs text-muted">
            {tab?.url}
          </span>
          <Action
            label={returning ? 'Return control to bot' : 'Take control'}
            icon={returning ? Undo2 : Hand}
            iconOnly
            disabled={returning ? !viewer.canReturn() : !viewer.canTake()}
            onClick={returning ? viewer.returnToBot : viewer.take}
          />
          <BrowserRuntimeAction sessionId={sessionId} view={view} />
        </>,
      )}
      <section
        id="browser-panel"
        role="tabpanel"
        aria-labelledby="utility-browser-tab"
        onKeyDownCapture={returnBrowserFocus}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto"
      >
        <BrowserStatusMessage view={view} />
        {view.state && view.state.tabs.length > 1 && (
          <select
            aria-label="Viewed browser tab"
            className="min-h-11 shrink-0 bg-base-100 px-3 text-sm text-base-content focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
            value={view.targetId}
            disabled={view.connection !== 'connected' || view.controller}
            onChange={(event) => viewer.select(event.target.value)}
          >
            {view.state.tabs.map((candidate) => (
              <option key={candidate.targetId} value={candidate.targetId}>
                {candidate.title || 'Untitled tab'}
              </option>
            ))}
          </select>
        )}
        {view.connection === 'connected' && tab?.loading && (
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
        {view.frame ? (
          <BrowserViewport
            viewer={viewer}
            frame={view.frame}
            dialog={tab?.dialog}
            enabled={enabled}
          />
        ) : (
          view.state?.browserId &&
          !['ended', 'crashed', 'unsupported'].includes(view.state.status) && (
            <p className="px-4 py-8 text-sm text-muted">
              {view.controller && !tab
                ? 'The controlled tab closed. Return control to the bot to continue.'
                : 'Waiting for the current tab image…'}
            </p>
          )
        )}
      </section>
    </SidebarActionsContext>
  );
}
