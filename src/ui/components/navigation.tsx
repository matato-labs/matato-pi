import { useEffect, useRef, useState, type ReactNode } from 'react';

import {
  Check,
  Clock3,
  CirclePause,
  MessageSquare,
  MoreHorizontal,
  Plus,
  Settings,
  Search,
  Trash2,
  Users,
  X,
} from 'lucide-react';

import { Link } from 'react-router-dom';

import { api, type Agent, type SessionRecord } from '../api.js';

import type { WorkspaceState } from '../hooks/useWorkspace.js';

import { Feedback, Loading, useAction } from './common.js';

/**
 * Use an explicit avatar label or derive up to two initials from the agent name.
 * @param agent - Agent name and optional avatar override.
 * @returns The uppercase avatar label.
 */
export function agentInitials(agent: Pick<Agent, 'name' | 'avatar_ref'>): string {
  if (agent.avatar_ref) return agent.avatar_ref.toUpperCase();

  const words = agent.name.trim().split(/\s+/);

  return (
    words.length === 1
      ? words[0]!.slice(0, 2)
      : words
          .slice(0, 2)
          .map((word) => word[0])
          .join('')
  ).toUpperCase();
}

/**
 * Render agent selection links and the create-agent action.
 * @param props - Workspace catalog and current selection.
 * @returns The horizontally scrollable agent navigation.
 */
export function AgentRail({ state }: { state: WorkspaceState }) {
  return (
    <nav id="agent-rail" className="agentRail" aria-label="Agents">
      {state.catalog.agents.map((agent) => (
        <Link
          key={agent.id}
          id={`select-agent-${agent.id}`}
          to={`/?agent=${agent.id}`}
          aria-label={agent.name}
          title={`${agent.name}${agent.archived_at ? ' (archived)' : ''}`}
          aria-current={agent.id === state.selectedId ? 'page' : undefined}
          className="agentAvatar"
        >
          {agentInitials(agent)}
        </Link>
      ))}
      <Link
        id="create-agent-link"
        to="/agents/new"
        aria-label="Create agent"
        title="Create agent"
        className="agentAvatar"
      >
        <Plus size={20} aria-hidden="true" />
      </Link>
    </nav>
  );
}

function RowActions({
  label,
  children,
}: {
  label: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;

    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;

      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape, true);

    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  return (
    <div
      className="sessionMenu"
      ref={menu}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="iconButton"
        aria-label={`Actions for ${label}`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <MoreHorizontal size={16} />
      </button>
      {open && <div className="sessionMenuOptions">{children(close)}</div>}
    </div>
  );
}

function InlineDelete({
  id,
  label,
  prompt,
  onDelete,
}: {
  id: string;
  label: string;
  prompt: string;
  onDelete: () => Promise<void>;
}) {
  const [confirm, setConfirm] = useState(false);
  const action = useAction();

  if (!confirm)
    return (
      <button
        id={`delete-${id}`}
        type="button"
        className="textButton"
        aria-label={`Delete ${label}`}
        onClick={() => setConfirm(true)}
      >
        <Trash2 size={13} /> Delete
      </button>
    );

  return (
    <div className="deleteConfirmation">
      <span>{prompt}</span>
      <button
        id={`confirm-delete-${id}`}
        className="iconButton danger"
        type="button"
        aria-label={`Confirm deletion of ${label}`}
        disabled={action.pending}
        onClick={() => void action.run(onDelete)}
      >
        <Check size={15} />
      </button>
      <button
        className="iconButton"
        type="button"
        aria-label="Cancel deletion"
        onClick={() => setConfirm(false)}
      >
        <X size={15} />
      </button>
      <Feedback error={action.error} />
    </div>
  );
}

function SessionRow({ session, state }: { session: SessionRecord; state: WorkspaceState }) {
  return (
    <div
      id={`conversation-${session.id}`}
      className={`sessionRow ${state.id === session.id ? 'selected' : ''}`}
    >
      <div className="sessionRowMain">
        <Link
          to={`/sessions/${encodeURIComponent(session.id)}`}
          aria-current={session.id === state.id ? 'page' : undefined}
          title={session.name || 'Untitled conversation'}
          aria-label={session.name || 'Untitled conversation'}
          className="conversationLink"
        >
          <span className="sessionAvatar" aria-hidden="true">
            <MessageSquare size={17} />
          </span>
          <span className="sessionSummary">
            <span className="sessionTitle">{session.name || 'Untitled conversation'}</span>
            <span className="sessionSubtitle">{session.status.replaceAll('_', ' ')}</span>
          </span>
          {session.updated_at && (
            <time dateTime={session.updated_at}>
              {new Date(session.updated_at).toLocaleDateString(undefined, {
                month: 'short',
                day: 'numeric',
              })}
            </time>
          )}
        </Link>
      </div>
    </div>
  );
}

function ConversationList({ state }: { state: WorkspaceState }) {
  const { result, error, search } = state.conversations;

  if (!state.selectedId) return null;

  return (
    <>
      <Feedback error={error} />
      {error && (
        <button type="button" className="textButton" onClick={state.refresh}>
          Retry
        </button>
      )}
      <div id="conversations">
        {!result && !error && <Loading label="Loading conversation…" />}
        {result?.sessions.length === 0 && search && (
          <p className="muted emptyList">No matching conversation.</p>
        )}
        {result?.sessions.map((session) => (
          <SessionRow key={session.id} session={session} state={state} />
        ))}
      </div>
    </>
  );
}

/**
 * List the selected agent's scheduled conversations and deletion controls.
 * @param props - Workspace selection, catalog, and refresh callback.
 * @returns Automation navigation, or null when no agent is selected.
 */
export function Automations({ state }: { state: WorkspaceState }) {
  if (!state.selectedId) return null;

  const owned = state.catalog.automations.filter(
    (automation) => automation.agent_id === state.selectedId,
  );

  return (
    <section className="automationNavigation">
      <h2>Automations</h2>
      <nav id="automation-session-groups" aria-label="Automations">
        {owned.map((automation) => (
          <div
            key={automation.id}
            className={`sessionRow ${state.id === automation.session_id ? 'selected' : ''}`}
          >
            <div className="sessionRowMain">
              <Link
                id={`automation-${automation.id}`}
                to={`/sessions/${encodeURIComponent(automation.session_id)}`}
                aria-current={state.id === automation.session_id ? 'page' : undefined}
                title={automation.job_name}
                aria-label={automation.job_name}
                className="automationLink"
              >
                {automation.enabled ? (
                  <Clock3 size={16} className="successText" aria-hidden="true" />
                ) : (
                  <CirclePause size={16} aria-hidden="true" />
                )}
                <span className="sessionSummary">
                  <span className="sessionTitle">{automation.job_name}</span>
                  <span className="sessionSubtitle">
                    {automation.enabled ? automation.schedule : 'Paused'}
                  </span>
                </span>
              </Link>
              {!state.selected?.archived_at && (
                <RowActions label={`automation ${automation.job_name}`}>
                  {(close) => (
                    <InlineDelete
                      id={`automation-${automation.id}`}
                      label={`automation ${automation.job_name}`}
                      prompt="Delete this automation? The conversation will be preserved."
                      onDelete={async () => {
                        await api.deleteAutomation(automation.id);
                        close();
                        state.refresh();
                      }}
                    />
                  )}
                </RowActions>
              )}
            </div>
          </div>
        ))}
        {!owned.length && <p className="muted emptyList">No automations yet.</p>}
      </nav>
    </section>
  );
}

function SidebarSearch({ state }: { state: WorkspaceState }) {
  return (
    <div className="sidebarHeader">
      <label className="searchField">
        <span className="srOnly">Search</span>
        <Search size={15} aria-hidden="true" />
        <input
          id="conversation-search"
          type="search"
          placeholder="Search"
          value={state.conversations.search}
          onChange={(event) => state.conversations.searchFor(event.target.value)}
        />
      </label>
      <button
        className="iconButton mobileOnly"
        type="button"
        aria-label="Close menu"
        onClick={state.drawer.close}
      >
        <X size={18} />
      </button>
    </div>
  );
}

/**
 * Render agent navigation, conversation search, and project settings access.
 * @param props - Workspace state including the mobile drawer controls.
 * @returns The session sidebar.
 */
export function SessionSidebar({ state }: { state: WorkspaceState }) {
  return (
    <aside
      id="session-sidebar"
      className={`sessionSidebar ${state.drawer.open ? 'open' : ''}`}
      aria-label="Sessions"
    >
      <div className="workspaceBrand">
        <span>Pi Bot</span>
        <Link className="textButton" to="/agents" aria-label="Manage agents">
          <Users size={16} aria-hidden="true" /> Agents
        </Link>
      </div>
      <AgentRail state={state} />
      <SidebarSearch state={state} />
      <div className="sidebarContent">
        <div className="sectionTitle">
          <h2 title={state.selected?.name}>
            {state.selected?.name || 'Agents'} <span>conversation</span>
          </h2>
        </div>
        <Feedback error={state.catalog.error} />
        <ConversationList state={state} />
      </div>
      <footer className="sidebarFooter">
        <Link id="project-settings-link" to="/settings">
          <Settings size={17} aria-hidden="true" /> Project settings
        </Link>
      </footer>
    </aside>
  );
}
