import { Menu, PanelRight, Plus, RotateCw } from 'lucide-react';

import { useCallback, useState, type CSSProperties } from 'react';

import type { SessionView } from '../apiTypes.ts';

import { Action, ActionLink } from '../components/actions.tsx';

import { Feedback, Loading } from '../components/common.tsx';

import { SessionSidebar } from '../components/navigation.tsx';

import { ContextSidebar } from '../components/contextSidebar.tsx';

import { useWorkspace, type WorkspaceState } from '../hooks/useWorkspace.ts';

import { usePanelFocus } from '../hooks/usePanelFocus.ts';

import { Conversation } from './conversation.tsx';

function ChatHeader({ state }: { state: WorkspaceState }) {
  const current = state.record?.id === state.id ? state.record : null;

  return (
    <header
      id="chat-header"
      className="flex min-h-16 shrink-0 items-center bg-base-100 px-6 max-[900px]:px-3"
    >
      <h1 className="sr-only">{current?.name || state.selected?.name || 'Matato Pi'}</h1>
      <div className="flex flex-1 items-center justify-end gap-2 max-[900px]:justify-between">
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
        <Action
          id="details-button"
          className="aria-expanded:bg-base-content/5"
          aria-controls="context-sidebar"
          aria-expanded={state.details.open}
          label="Details"
          aria-label="Bot details and automations"
          icon={PanelRight}
          onClick={state.details.toggle}
        />
      </div>
    </header>
  );
}

function EmptyWorkspaceContent({ state }: { state: WorkspaceState }) {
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

function useTokenUsage(sessionId: string | undefined) {
  const [usage, setUsage] = useState<{ id: string; value: SessionView['token_usage'] }>();
  const onTokenUsage = useCallback((id: string, value: SessionView['token_usage']) => {
    setUsage({ id, value });
  }, []);

  return { tokenUsage: usage?.id === sessionId ? usage?.value : undefined, onTokenUsage };
}

/**
 * Compose conversation navigation, the active session, and responsive agent details.
 * @returns The workspace shell with focus handling for narrow-screen panels.
 */
export function Workspace() {
  const state = useWorkspace();
  const [detailsWidth, setDetailsWidth] = useState(320);
  const { tokenUsage, onTokenUsage } = useTokenUsage(state.id);
  const panel = state.drawer.open
    ? 'session-sidebar'
    : state.details.open
      ? 'context-sidebar'
      : null;

  const covered = state.narrow && !!panel;

  usePanelFocus(state.narrow ? panel : null);

  return (
    <div
      className="grid h-dvh grid-cols-[17rem_minmax(0,1fr)] overflow-hidden bg-base-300 text-base-content data-[details=true]:grid-cols-[17rem_minmax(0,1fr)_var(--details-width)] max-[900px]:grid-cols-[minmax(0,1fr)] max-[900px]:data-[details=true]:grid-cols-[minmax(0,1fr)]"
      data-details={state.details.open}
      style={{ '--details-width': `${detailsWidth}px` } as CSSProperties}
    >
      <SessionSidebar state={state} />
      <SidebarBackdrops state={state} />
      <main
        className="col-start-2 row-start-1 flex min-h-0 min-w-0 flex-col overflow-hidden max-[900px]:col-start-1"
        aria-hidden={covered}
      >
        <ChatHeader state={state} />
        {state.id && state.catalog.error && (
          <div className="px-6 py-2">
            <Feedback error={state.catalog.error} />
            <Action label="Retry loading bots" icon={RotateCw} onClick={state.refresh} />
          </div>
        )}
        {state.id ? (
          <Conversation
            key={state.id}
            id={state.id}
            name={state.selected?.name}
            readOnly={!!state.selected?.archived_at}
            visible={!covered}
            onRead={state.refresh}
            onMetadata={state.onMetadata}
            onTokenUsage={onTokenUsage}
          />
        ) : (
          <EmptyWorkspace state={state} />
        )}
      </main>
      <ContextSidebar
        state={state}
        width={detailsWidth}
        onResize={setDetailsWidth}
        tokenUsage={tokenUsage}
      />
    </div>
  );
}
