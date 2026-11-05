import { useEffect, useState } from 'react';

import { Check, Menu, MessageSquare, PanelRight, Pencil, Plus, X } from 'lucide-react';

import { Link } from 'react-router-dom';

import { api } from '../api.js';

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
        maxLength={240}
        onChange={(event) => setName(event.target.value)}
      />
      <button
        className="inline-flex size-11 min-[900px]:size-8 shrink-0 items-center justify-center rounded-md text-muted hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-45"
        aria-label="Save name"
        disabled={action.pending}
      >
        <Check size={16} />
      </button>
      <button
        className="inline-flex size-11 min-[900px]:size-8 shrink-0 items-center justify-center rounded-md text-muted hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        type="button"
        aria-label="Cancel rename"
        onClick={cancel}
      >
        <X size={16} />
      </button>
      <Feedback error={action.error} />
    </form>
  );
}

function ChatHeading({
  current,
  agentName,
}: {
  current: WorkspaceState['record'];
  agentName?: string;
}) {
  return (
    <div className="min-w-0">
      <h1 className="truncate text-sm font-semibold tracking-tight">
        {current?.name || agentName || 'Matato Pi'}
      </h1>
      <p className="truncate text-xs text-muted">
        {current ? current.status.replaceAll('_', ' ') : 'Select a bot'}
      </p>
    </div>
  );
}

function ChatHeader({ state }: { state: WorkspaceState }) {
  const [renaming, setRenaming] = useState(false);

  useEffect(() => {
    setRenaming(false);
  }, [state.id]);

  const current = state.record?.id === state.id ? state.record : null;

  return (
    <header
      id="chat-header"
      className="flex h-16 shrink-0 items-center gap-2 bg-base-100 px-6 max-[900px]:px-4"
    >
      <button
        id="mobile-menu-button"
        type="button"
        className="hidden size-11 shrink-0 items-center justify-center rounded-md text-muted hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary max-[900px]:inline-flex"
        aria-controls="session-sidebar"
        aria-expanded={state.drawer.open}
        aria-label={state.drawer.open ? 'Close menu' : 'Open menu'}
        onClick={state.drawer.toggle}
      >
        <Menu size={20} />
      </button>
      <span
        className="mr-1 grid size-8 shrink-0 place-items-center rounded-md text-[11px] font-semibold text-primary"
        aria-hidden="true"
      >
        {state.selected ? agentInitials(state.selected) : <MessageSquare size={18} />}
      </span>
      {renaming ? (
        <RenameConversation state={state} cancel={() => setRenaming(false)} />
      ) : (
        <>
          <ChatHeading current={current} agentName={state.selected?.name} />
          {current && !state.selected?.archived_at && (
            <button
              className="inline-flex size-11 min-[900px]:size-8 shrink-0 items-center justify-center rounded-md text-muted hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              type="button"
              aria-label="Rename conversation"
              onClick={() => setRenaming(true)}
            >
              <Pencil size={14} />
            </button>
          )}
        </>
      )}
      <button
        id="details-button"
        type="button"
        className="ml-auto inline-flex size-11 min-[900px]:size-8 shrink-0 items-center justify-center rounded-md text-muted hover:text-base-content aria-expanded:bg-primary/10 aria-expanded:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        aria-controls="context-sidebar"
        aria-expanded={state.details.open}
        aria-label="Bot details"
        onClick={state.details.toggle}
      >
        <PanelRight size={19} />
      </button>
    </header>
  );
}

function EmptyWorkspace({ state }: { state: WorkspaceState }) {
  return (
    <div className="grid flex-1 place-items-center overflow-y-auto p-6">
      <div className="w-full max-w-lg">
        {state.error ? (
          <>
            <Feedback error={state.error} />
            <button
              className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              type="button"
              onClick={state.refresh}
            >
              Retry conversation
            </button>
          </>
        ) : state.opening || state.selectedId ? (
          <Loading label="Opening conversation…" />
        ) : (
          !state.catalog.error && (
            <>
              <h2 className="mb-2 text-xl font-semibold">Create your first bot</h2>
              <p className="mb-4 text-sm text-muted">
                Give your bot a name and describe its responsibility in its instructions. You can
                create more bots for different tasks.
              </p>
              <Link
                id="start-agent-link"
                className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-content hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                to="/agents/new"
              >
                <Plus size={16} /> Create a bot
              </Link>
            </>
          )
        )}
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
