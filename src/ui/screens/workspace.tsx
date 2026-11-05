import { useEffect, useRef, useState } from 'react';

import { Check, Menu, MessageSquare, PanelRight, Pencil, Plus, RotateCw, X } from 'lucide-react';

import { api, type SessionStatus } from '../api.js';

import { Action, ActionLink } from '../components/actions.js';

import { Feedback, Loading, useAction } from '../components/common.js';

import { agentInitials, SessionSidebar } from '../components/navigation.js';

import { ContextSidebar } from '../components/contextSidebar.js';

import { useWorkspace, type WorkspaceState } from '../hooks/useWorkspace.js';

import { usePanelFocus } from '../hooks/usePanelFocus.js';

import { Conversation } from './conversation.js';

function RenameConversation({ state, cancel }: { state: WorkspaceState; cancel: () => void }) {
  const [name, setName] = useState(state.record?.name || '');
  const action = useAction();

  return (
    <form
      className="flex min-w-0 flex-1 items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();

        if (!state.id) return;

        const id = state.id;
        void action.run(async () => {
          const { session } = await api.updateSession(id, { name: name.trim() || null });
          state.onMetadata(session);
          cancel();
          state.refresh();
        });
      }}
    >
      <label className="sr-only" htmlFor="conversation-name">
        Conversation name
      </label>
      <input
        autoFocus
        id="conversation-name"
        className="w-full min-w-0 rounded-lg bg-base-200 px-3 py-2 text-sm text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        value={name}
        disabled={action.pending}
        maxLength={240}
        onChange={(event) => setName(event.target.value)}
      />
      <Action
        label="Save"
        aria-label="Save name"
        icon={Check}
        type="submit"
        aria-busy={action.pending}
      />
      <Action
        label="Cancel"
        aria-label="Cancel rename"
        icon={X}
        disabled={action.pending}
        onClick={cancel}
      />
      <Feedback error={action.error} />
    </form>
  );
}

const statusLabels: Record<SessionStatus, string> = {
  starting: 'Starting',
  settled: 'Ready',
  working: 'Working',
  waiting_for_input: 'Waiting for your response',
  retrying: 'Reconnecting',
  compacting: 'Preparing conversation',
  stopped: 'Stopped',
  interrupted: 'Interrupted',
  failed: 'Failed',
};

function ChatHeading({
  current,
  agentName,
}: {
  current: WorkspaceState['record'];
  agentName?: string;
}) {
  return (
    <div className="min-w-0 flex-1">
      <h1 className="line-clamp-2 text-sm font-semibold tracking-tight wrap-anywhere">
        {current?.name || agentName || 'Matato Pi'}
      </h1>
      <p className="truncate text-xs text-muted">
        {current
          ? (statusLabels[current.status as SessionStatus] ?? 'Status unavailable')
          : 'Select a bot'}
      </p>
    </div>
  );
}

function ChatAvatar({ agent }: { agent: WorkspaceState['selected'] }) {
  return (
    <span
      className="grid size-8 shrink-0 place-items-center rounded-md text-xs font-medium"
      aria-hidden="true"
    >
      {agent ? agentInitials(agent) : <MessageSquare size={18} />}
    </span>
  );
}

function ChatHeader({ state }: { state: WorkspaceState }) {
  const [renaming, setRenaming] = useState(false);
  const renameTrigger = useRef<HTMLButtonElement>(null);
  const finishRenaming = () => {
    setRenaming(false);
    requestAnimationFrame(() => renameTrigger.current?.focus());
  };

  useEffect(() => {
    setRenaming(false);
  }, [state.id]);

  const current = state.record?.id === state.id ? state.record : null;

  return (
    <header
      id="chat-header"
      className="flex min-h-16 shrink-0 items-center gap-3 bg-base-100 px-6 max-[900px]:flex-col max-[900px]:items-stretch max-[900px]:gap-1 max-[900px]:px-3 max-[900px]:py-2"
    >
      <div className="flex min-h-11 min-w-0 flex-1 items-center gap-2">
        {!renaming && <ChatAvatar agent={state.selected} />}
        {renaming ? (
          <RenameConversation state={state} cancel={finishRenaming} />
        ) : (
          <>
            <ChatHeading current={current} agentName={state.selected?.name} />
            {current && !state.selected?.archived_at && (
              <Action
                ref={renameTrigger}
                label="Rename"
                aria-label="Rename conversation"
                icon={Pencil}
                iconOnly
                onClick={() => setRenaming(true)}
              />
            )}
          </>
        )}
      </div>
      <div className="flex shrink-0 items-center justify-between gap-2">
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

/**
 * Compose conversation navigation, the active session, and responsive agent details.
 * @returns The workspace shell with focus handling for narrow-screen panels.
 */
export function Workspace() {
  const state = useWorkspace();
  const panel = state.drawer.open
    ? 'session-sidebar'
    : state.details.open
      ? 'context-sidebar'
      : null;

  const covered = state.narrow && !!panel;

  usePanelFocus(state.narrow ? panel : null);

  return (
    <div
      className="grid h-dvh grid-cols-[17rem_minmax(0,1fr)] overflow-hidden bg-base-300 text-base-content data-[details=true]:grid-cols-[17rem_minmax(0,1fr)_20rem] max-[900px]:grid-cols-[minmax(0,1fr)] max-[900px]:data-[details=true]:grid-cols-[minmax(0,1fr)]"
      data-details={state.details.open}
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
          />
        ) : (
          <EmptyWorkspace state={state} />
        )}
      </main>
      <ContextSidebar state={state} />
    </div>
  );
}
