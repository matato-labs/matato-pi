import { Bot, Globe2, Menu, PanelRight, Plus, RotateCw } from 'lucide-react';

import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';

import { useLocation } from 'react-router-dom';

import { Action, ActionLink, SidebarActionsContext } from '../components/actions.tsx';

import { BrowserSidebar } from '../components/browserSidebar.tsx';
import { Feedback, Loading } from '../components/common.tsx';

import { ChatLinkContext } from '../components/richText.tsx';

import { SessionSidebar } from '../components/navigation.tsx';

import { UtilityPanel } from '../components/utilityPanel.tsx';

import { useWorkspace, type WorkspaceState } from '../hooks/useWorkspace.ts';

import { usePanelFocus } from '../hooks/usePanelFocus.ts';

import { Conversation } from './conversation.tsx';

import { BackgroundBrowserStatus } from '../components/backgroundBrowserStatus.tsx';

type State = ReturnType<typeof useWorkspace>;

function SharedBrowserControls({ state }: { state: State }) {
  if (window.desktop) return null;

  return (
    <>
      {state.id && <BackgroundBrowserStatus sessionId={state.id} />}
      <Action
        id="browser-button"
        label="Browser"
        aria-label="Open browser"
        icon={Globe2}
        aria-controls="utility-panel"
        aria-expanded={state.utility.browserOpen}
        className="aria-expanded:bg-base-content/5"
        onClick={state.utility.openBrowser}
      />
    </>
  );
}

function WorkspaceControls({
  state,
  docked,
  closeBrowser,
}: {
  state: State;
  docked: boolean;
  closeBrowser: () => void;
}) {
  const current = state.record?.id === state.id ? state.record : null;

  return (
    <SidebarActionsContext value={true}>
      <h1 className="sr-only">{current?.name || state.selected?.name || 'Matato Pi'}</h1>
      <div
        data-desktop={Boolean(window.desktop)}
        data-docked={docked}
        className="pointer-events-none absolute inset-x-6 top-2.5 z-10 flex items-center justify-end gap-2 data-[desktop=true]:right-11 min-[900px]:data-[desktop=true]:data-[docked=true]:right-0 max-[900px]:inset-x-3 max-[900px]:justify-between [&_button]:pointer-events-auto"
      >
        <Action
          id="mobile-menu-button"
          className="min-[900px]:hidden"
          aria-controls="session-sidebar"
          aria-expanded={state.drawer.open}
          label={state.drawer.open ? 'Close menu' : 'Menu'}
          aria-label={state.drawer.open ? 'Close menu' : 'Open menu'}
          icon={Menu}
          onClick={state.drawer.toggle}
        />
        <div className="flex gap-2">
          <SharedBrowserControls state={state} />
          <Action
            id="details-button"
            className="aria-expanded:bg-base-content/5"
            aria-controls="utility-panel"
            aria-expanded={state.details.open}
            label="Details"
            aria-label="Bot details and automations"
            icon={window.desktop ? Bot : PanelRight}
            onClick={() => {
              closeBrowser();
              state.details.toggle();
            }}
          />
        </div>
      </div>
    </SidebarActionsContext>
  );
}

function EmptyWorkspaceContent({ state }: { state: WorkspaceState }) {
  const location = useLocation();
  if (state.catalog.initialLoading) return <Loading label="Loading bots…" />;
  if (state.catalog.error || state.error) {
    return (
      <>
        <Feedback error={state.catalog.error || state.error} />
        <Action
          label={state.catalog.error ? 'Retry loading bots' : 'Retry conversation'}
          icon={RotateCw}
          onClick={state.refresh}
        />
      </>
    );
  }
  if (state.opening || state.selectedId) return <Loading label="Opening conversation…" />;

  return (
    <>
      <h2 className="mb-2 text-xl font-semibold">Create your first bot</h2>
      <p className="mb-4 text-sm text-muted">
        Give your bot a name and describe its responsibility in its instructions. You can create
        more bots for different tasks.
      </p>
      <ActionLink
        id="start-agent-link"
        to="/agents/new"
        state={{ backgroundLocation: location }}
        label="Create a bot"
        icon={Plus}
        appearance="primary"
      />
    </>
  );
}

function EmptyWorkspace({ state }: { state: WorkspaceState }) {
  return (
    <div className="grid flex-1 place-items-center overflow-y-auto p-6">
      <div className="w-full max-w-lg">
        <EmptyWorkspaceContent state={state} />
      </div>
    </div>
  );
}

function SidebarBackdrops({ state }: { state: WorkspaceState }) {
  return (
    <>
      {state.drawer.open && (
        <button
          type="button"
          id="mobile-sidebar-backdrop"
          className="fixed inset-0 z-20 hidden cursor-pointer bg-base-300/75 max-[900px]:block"
          aria-label="Close menu"
          onClick={state.drawer.close}
        />
      )}
      {state.details.open && (
        <button
          type="button"
          className="fixed inset-0 z-20 hidden cursor-pointer bg-base-300/75 max-[900px]:block"
          aria-label="Dismiss bot details"
          onClick={state.details.close}
        />
      )}
    </>
  );
}

function useVisibleWorkspace(narrow: boolean) {
  const workspace = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const style = workspace.current?.style;
    if (!narrow || !viewport || !style) return;

    const reset = () => {
      style.removeProperty('position');
      style.removeProperty('inset');
      style.removeProperty('height');
      style.removeProperty('--workspace-height');
    };
    const resize = () => {
      // The software keyboard can shrink the visual viewport without changing dvh.
      if (viewport.scale !== 1 || viewport.height >= window.innerHeight) return reset();

      style.position = 'fixed';
      style.inset = `${viewport.offsetTop}px 0 auto`;
      style.height = 'var(--workspace-height)';
      style.setProperty('--workspace-height', `${viewport.height}px`);
    };

    resize();
    viewport.addEventListener('resize', resize);
    viewport.addEventListener('scroll', resize);

    return () => {
      viewport.removeEventListener('resize', resize);
      viewport.removeEventListener('scroll', resize);
      reset();
    };
  }, [narrow]);

  return workspace;
}

function WorkspaceMain({
  state,
  covered,
  browserOpen,
  closeBrowser,
}: {
  state: State;
  covered: boolean;
  browserOpen: boolean;
  closeBrowser: () => void;
}) {
  return (
    <main
      className="relative col-start-2 row-start-1 flex min-h-0 min-w-0 flex-col overflow-hidden pt-16 max-[900px]:col-start-1"
      aria-hidden={covered}
    >
      <WorkspaceControls
        state={state}
        docked={browserOpen || state.utility.open}
        closeBrowser={closeBrowser}
      />
      <WorkspaceConversation
        state={state}
        covered={covered}
        browserCoversChat={state.narrow && browserOpen}
      />
    </main>
  );
}

function WorkspaceConversation({
  state,
  covered,
  browserCoversChat,
}: {
  state: State;
  covered: boolean;
  browserCoversChat: boolean;
}) {
  return (
    <div className="contents" inert={browserCoversChat}>
      {state.id && state.catalog.error && (
        <div className="px-6 pb-2">
          <Feedback error={state.catalog.error} />
          <Action label="Retry loading bots" icon={RotateCw} onClick={state.refresh} />
        </div>
      )}
      {state.id ? (
        <ChatLinkContext value={state.selected?.archived_at ? undefined : state.utility.openLink}>
          {state.utility.linkError && (
            <div className="px-6">
              <Feedback error={state.utility.linkError} />
            </div>
          )}
          <Conversation
            key={state.id}
            id={state.id}
            name={state.selected?.name}
            bots={state.catalog.agents.filter(
              (bot) => bot.id !== state.selectedId && !bot.archived_at,
            )}
            readOnly={!!state.selected?.archived_at}
            visible={!covered && !browserCoversChat}
            onRead={state.refresh}
            onMetadata={state.onMetadata}
          />
        </ChatLinkContext>
      ) : (
        <EmptyWorkspace state={state} />
      )}
    </div>
  );
}

function narrowWorkspacePanel(state: State) {
  if (!state.narrow) return null;
  if (state.drawer.open) return 'session-sidebar';
  return state.utility.open ? 'utility-panel' : null;
}

function useWorkspacePanelFocus(state: State, browserExpanded: boolean) {
  const panel = browserExpanded ? 'utility-panel' : narrowWorkspacePanel(state);

  usePanelFocus(panel, browserExpanded || state.narrow || !state.utility.automatic);

  return !!panel;
}

function personalBrowserVisible(state: State, open: boolean) {
  return open && !state.utility.open && !state.drawer.open;
}

function PersonalBrowser({
  state,
  open,
  setOpen,
}: {
  state: State;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  if (!window.desktop) return null;

  return (
    <>
      <SidebarActionsContext value={true}>
        <Action
          ref={button}
          className="absolute top-2.5 right-0 z-10 aria-expanded:bg-base-content/5"
          label="Browser sidebar"
          icon={PanelRight}
          aria-controls="browser-sidebar"
          aria-expanded={open}
          onClick={() => {
            if (state.utility.open) state.utility.close();
            setOpen(!open);
          }}
        />
      </SidebarActionsContext>
      <BrowserSidebar
        open={open}
        close={() => {
          setOpen(false);
          button.current?.focus();
        }}
      />
    </>
  );
}

/**
 * Compose conversation navigation, the active session, and responsive agent details.
 * @returns The workspace shell with focus handling for narrow-screen panels.
 */
export function Workspace({ pauseNavigation = false }: { pauseNavigation?: boolean }) {
  const state = useWorkspace(pauseNavigation);
  const workspace = useVisibleWorkspace(state.narrow);
  const [detailsWidth, setDetailsWidth] = useState(320);
  const [personalOpen, setPersonalOpen] = useState(false);
  const browserOpen = personalBrowserVisible(state, personalOpen);
  const [browserWidth, setBrowserWidth] = useState(() =>
    Math.max(320, Math.min((window.innerWidth - 272) * 0.45, window.innerWidth - 272 - 320)),
  );
  const browserExpanded = state.utility.browserOpen && state.utility.expanded;
  const covered = useWorkspacePanelFocus(state, browserExpanded);

  return (
    <div
      ref={workspace}
      className={`relative grid h-dvh grid-cols-[17rem_minmax(0,1fr)] overflow-hidden bg-base-300 text-base-content data-[details=true]:grid-cols-[17rem_minmax(0,1fr)_var(--details-width)] max-[900px]:grid-cols-[minmax(0,1fr)] max-[900px]:data-[details=true]:grid-cols-[minmax(0,1fr)]${state.utility.browserOpen && !browserExpanded ? ' min-[900px]:data-[details=true]:grid-cols-[clamp(184px,calc(100vw-var(--details-width)-288px),17rem)_minmax(0,1fr)_var(--details-width)]' : ''}`}
      data-details={browserOpen || (state.utility.open && !browserExpanded)}
      style={
        {
          '--details-width': `${state.utility.browserOpen ? browserWidth : detailsWidth}px`,
        } as CSSProperties
      }
    >
      <SessionSidebar state={state} covered={browserExpanded} />
      <SidebarBackdrops state={state} />
      <WorkspaceMain
        state={state}
        covered={covered}
        browserOpen={browserOpen}
        closeBrowser={() => setPersonalOpen(false)}
      />
      <PersonalBrowser state={state} open={browserOpen} setOpen={setPersonalOpen} />
      <UtilityPanel
        state={state}
        detailsWidth={{ value: detailsWidth, set: setDetailsWidth }}
        browserWidth={{ value: browserWidth, set: setBrowserWidth }}
      />
    </div>
  );
}
