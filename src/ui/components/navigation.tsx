import { useState } from 'react';
import {
  Archive,
  Check,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  Settings,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { api, type Agent, type SessionRecord } from '../api.js';
import type { WorkspaceState } from '../hooks/useWorkspace.js';
import { Feedback, Loading, useAction } from './common.js';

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
export function AgentRail({ state }: { state: WorkspaceState }) {
  return (
    <nav id="agent-rail" className="agentRail" aria-label="Agents">
      <Link
        id="unassigned-agent"
        to="/"
        aria-label="Unassigned conversations"
        title="Unassigned conversations"
        aria-current={!state.selectedId ? 'page' : undefined}
        className="agentAvatar"
      >
        <MessageSquare size={20} aria-hidden="true" />
      </Link>
      <div className="railDivider" />
      {state.catalog.agents
        .filter((agent) => !agent.archived_at || agent.id === state.selectedId)
        .map((agent) => (
          <Link
            key={agent.id}
            id={`select-agent-${agent.id}`}
            to={`/?agent=${agent.id}`}
            aria-label={agent.name}
            title={agent.name}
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
      <Link
        id="project-settings-link"
        className="agentAvatar railBottom"
        to="/settings"
        aria-label="Project settings"
        title="Project settings"
      >
        <Settings size={20} aria-hidden="true" />
      </Link>
    </nav>
  );
}
function SessionActions({ session, refresh }: { session: SessionRecord; refresh: () => void }) {
  const action = useAction();
  const mutate = (field: 'pinned_at' | 'archived_at') =>
    void action.run(async () => {
      await api.updateSession(session.id, { [field]: session[field] ? null : new Date().toISOString() });
      refresh();
    });
  return (
    <details className="sessionMenu">
      <summary aria-label={`Actions for ${session.name || 'conversation'}`}>
        <MoreHorizontal size={16} />
      </summary>
      <div>
        <button type="button" className="textButton" disabled={action.pending} onClick={() => mutate('pinned_at')}>
          <Pin size={13} />
          {session.pinned_at ? 'Unpin' : 'Pin'}
        </button>
        <button type="button" className="textButton" disabled={action.pending} onClick={() => mutate('archived_at')}>
          <Archive size={13} />
          {session.archived_at ? 'Unarchive' : 'Archive'}
        </button>
        <Feedback error={action.error} />
      </div>
    </details>
  );
}
function DeleteSession({ session, state }: { session: SessionRecord; state: WorkspaceState }) {
  const [confirm, setConfirm] = useState(false);
  const action = useAction();
  const label = session.name || 'conversation';
  if (!confirm)
    return (
      <button
        id={`delete-session-${session.id}`}
        type="button"
        className="iconButton"
        aria-label={`Delete ${label}`}
        onClick={() => setConfirm(true)}
      >
        <Trash2 size={13} />
      </button>
    );
  return (
    <div className="deleteConfirmation">
      <span>Delete this conversation?</span>
      <button
        id={`confirm-delete-session-${session.id}`}
        className="iconButton danger"
        type="button"
        aria-label={`Confirm deletion of ${label}`}
        disabled={action.pending}
        onClick={() =>
          void action.run(async () => {
            await api.deleteSession(session.id);
            state.afterDelete(session.id);
          })
        }
      >
        <Check size={15} />
      </button>
      <button className="iconButton" type="button" aria-label="Cancel deletion" onClick={() => setConfirm(false)}>
        <X size={15} />
      </button>
      <Feedback error={action.error} />
    </div>
  );
}
function SessionRow({ session, state }: { session: SessionRecord; state: WorkspaceState }) {
  return (
    <div id={`conversation-${session.id}`} className={`sessionRow ${state.id === session.id ? 'selected' : ''}`}>
      <div className="sessionRowMain">
        {session.pinned_at && <Pin size={12} aria-label="Pinned" />}
        <Link
          to={`/sessions/${encodeURIComponent(session.id)}`}
          aria-current={session.id === state.id ? 'page' : undefined}
          title={session.name || 'Untitled conversation'}
        >
          {session.name || 'Untitled conversation'}
        </Link>
        <DeleteSession session={session} state={state} />
        <SessionActions session={session} refresh={state.refresh} />
      </div>
    </div>
  );
}
function Pagination({ state }: { state: WorkspaceState }) {
  const { result, page, setPage } = state.conversations;
  if (!result) return null;
  if (page === 1 && result.total <= result.page_size) return null;
  return (
    <nav className="pagination" aria-label="Conversation pages">
      <button
        id="previous-conversations"
        className="button ghost small"
        type="button"
        disabled={page === 1}
        onClick={() => setPage((value) => value - 1)}
      >
        Previous
      </button>
      <span>{page}</span>
      <button
        id="more-conversations"
        className="button ghost small"
        type="button"
        disabled={page * result.page_size >= result.total}
        onClick={() => setPage((value) => value + 1)}
      >
        Next
      </button>
    </nav>
  );
}
function ConversationList({ state }: { state: WorkspaceState }) {
  const { result, error, search } = state.conversations;
  return (
    <>
      <Feedback error={error} />
      {error && (
        <button type="button" className="textButton" onClick={state.refresh}>
          Retry
        </button>
      )}
      <div id="conversations">
        {!result && !error && <Loading label="Loading sessions…" />}
        {result?.sessions.length === 0 && (
          <p id="conversations-empty" className="muted emptyList">
            No sessions {search ? 'match your search.' : 'yet.'}
          </p>
        )}
        {result?.sessions.map((session) => (
          <SessionRow key={session.id} session={session} state={state} />
        ))}
      </div>
      <Pagination state={state} />
    </>
  );
}
function Automations({ state }: { state: WorkspaceState }) {
  if (!state.selectedId) return null;
  const owned = state.catalog.automations.filter((automation) => automation.agent_id === state.selectedId);
  return (
    <section className="automationNavigation">
      <h2>Automations</h2>
      <nav id="automation-session-groups" aria-label="Automations">
        {owned.map((automation) => (
          <Link
            className={`automationLink ${state.id === automation.session_id ? 'selected' : ''}`}
            key={automation.id}
            id={`automation-${automation.id}`}
            to={`/sessions/${encodeURIComponent(automation.session_id)}`}
            aria-current={state.id === automation.session_id ? 'page' : undefined}
          >
            {automation.job_name}
          </Link>
        ))}
        {!owned.length && <p className="muted emptyList">No automations yet.</p>}
      </nav>
    </section>
  );
}
function SidebarHeading({ state }: { state: WorkspaceState }) {
  return (
    <div className="sidebarHeader">
      <Terminal size={18} aria-hidden="true" />
      <strong>{state.selected?.name || 'Pi Bot'}</strong>
      {state.selected && (
        <Link
          className="iconButton"
          to={`/agents/${state.selected.id}/edit`}
          aria-label="Edit agent"
          title="Edit agent"
        >
          <Pencil size={15} />
        </Link>
      )}
      <button className="iconButton mobileOnly" type="button" aria-label="Close menu" onClick={state.drawer.close}>
        <X size={18} />
      </button>
    </div>
  );
}
export function SessionSidebar({ state }: { state: WorkspaceState }) {
  const { conversations } = state;
  return (
    <aside id="session-sidebar" className={`sessionSidebar ${state.drawer.open ? 'open' : ''}`} aria-label="Sessions">
      <SidebarHeading state={state} />
      <div className="sidebarContent">
        <div className="sectionTitle">
          <h2>Sessions</h2>
          <button
            className="iconButton"
            type="button"
            aria-label="New session"
            disabled={state.action.pending || !!state.selected?.archived_at}
            onClick={state.start}
          >
            <Plus size={17} />
          </button>
        </div>
        <label className="searchField">
          <span className="srOnly">Search conversations</span>
          <input
            id="conversation-search"
            type="search"
            placeholder="Search conversations…"
            value={conversations.search}
            onChange={(event) => conversations.searchFor(event.target.value)}
          />
        </label>
        <button
          id="toggle-archived"
          type="button"
          className="textButton archivedToggle"
          aria-pressed={conversations.archived}
          onClick={conversations.toggleArchived}
        >
          <Archive size={13} aria-hidden="true" />
          {conversations.archived ? 'Showing archived' : 'Show archived'}
        </button>
        <Feedback error={state.catalog.error || state.action.error} />
        <ConversationList state={state} />
        <Automations state={state} />
      </div>
    </aside>
  );
}
