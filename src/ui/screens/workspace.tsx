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
      className="renameForm"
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
      <label className="srOnly" htmlFor="conversation-name">
        Conversation name
      </label>
      <input
        autoFocus
        id="conversation-name"
        value={name}
        maxLength={240}
        onChange={(event) => setName(event.target.value)}
      />
      <button className="iconButton" aria-label="Save name" disabled={action.pending}>
        <Check size={16} />
      </button>
      <button className="iconButton" type="button" aria-label="Cancel rename" onClick={cancel}>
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
    <div className="chatHeading">
      <h1>{current?.name || agentName || 'Matato Pi'}</h1>
      <p>{current ? current.status.replaceAll('_', ' ') : 'Select an agent'}</p>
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
    <header id="chat-header" className="chatHeader">
      <button
        id="mobile-menu-button"
        type="button"
        className="iconButton mobileOnly"
        aria-controls="session-sidebar"
        aria-expanded={state.drawer.open}
        aria-label={state.drawer.open ? 'Close menu' : 'Open menu'}
        onClick={state.drawer.toggle}
      >
        <Menu size={20} />
      </button>
      <span className="headerAvatar" aria-hidden="true">
        {state.selected ? agentInitials(state.selected) : <MessageSquare size={18} />}
      </span>
      {renaming ? (
        <RenameConversation state={state} cancel={() => setRenaming(false)} />
      ) : (
        <>
          <ChatHeading current={current} agentName={state.selected?.name} />
          {current && !state.selected?.archived_at && (
            <button
              className="iconButton"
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
        className="iconButton detailsToggle"
        aria-controls="context-sidebar"
        aria-expanded={state.details.open}
        aria-label="Agent details"
        onClick={state.details.toggle}
      >
        <PanelRight size={19} />
      </button>
    </header>
  );
}

function EmptyWorkspace({ state }: { state: WorkspaceState }) {
  return (
    <div className="newConversation">
      <div>
        {state.error ? (
          <>
            <Feedback error={state.error} />
            <button className="button outline" type="button" onClick={state.refresh}>
              Retry conversation
            </button>
          </>
        ) : state.opening || state.selectedId ? (
          <Loading label="Opening conversation…" />
        ) : (
          !state.catalog.error && (
            <Link id="start-agent-link" className="button primary" to="/agents/new">
              <Plus size={16} /> Create agent
            </Link>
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
          className="sidebarBackdrop"
          aria-label="Close menu"
          onClick={state.drawer.close}
        />
      )}
      {state.details.open && (
        <button
          type="button"
          className="sidebarBackdrop contextBackdrop"
          aria-label="Dismiss agent details"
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
    <div className={`workspace ${state.details.open ? 'withContext' : ''}`}>
      <SessionSidebar state={state} />
      <SidebarBackdrops state={state} />
      <main className="conversationMain" aria-hidden={covered}>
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
