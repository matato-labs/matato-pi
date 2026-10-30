import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Archive,
  Check,
  ChevronDown,
  Clock3,
  CirclePause,
  MessageSquare,
  MoreHorizontal,
  Pin,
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
    </nav>
  );
}
function RowActions({ label, children }: { label: string; children: (close: () => void) => ReactNode }) {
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
function SessionActions({ session, state }: { session: SessionRecord; state: WorkspaceState }) {
  const action = useAction();
  const mutate = (field: 'pinned_at' | 'archived_at', close: () => void) =>
    void action.run(async () => {
      await api.updateSession(session.id, { [field]: session[field] ? null : new Date().toISOString() });
      close();
      state.refresh();
    });
  return (
    <RowActions label={session.name || 'conversation'}>
      {(close) => (
        <>
          <button
            type="button"
            className="textButton"
            disabled={action.pending}
            onClick={() => mutate('pinned_at', close)}
          >
            <Pin size={13} />
            {session.pinned_at ? 'Unpin' : 'Pin'}
          </button>
          <button
            type="button"
            className="textButton"
            disabled={action.pending}
            onClick={() => mutate('archived_at', close)}
          >
            <Archive size={13} />
            {session.archived_at ? 'Unarchive' : 'Archive'}
          </button>
          <InlineDelete
            id={`session-${session.id}`}
            label={session.name || 'conversation'}
            prompt="Delete this conversation?"
            onDelete={async () => {
              await api.deleteSession(session.id);
              close();
              state.afterDelete(session.id);
            }}
          />
          <Feedback error={action.error} />
        </>
      )}
    </RowActions>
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
              {new Date(session.updated_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
            </time>
          )}
        </Link>
        <SessionActions session={session} state={state} />
      </div>
    </div>
  );
}
function Pagination({ conversations }: { conversations: WorkspaceState['conversations'] }) {
  const { result, page, setPage, archived } = conversations;
  if (!result) return null;
  if (page === 1 && result.total <= result.page_size) return null;
  const scope = archived ? 'archived-conversations' : 'conversations';
  const suffix = archived ? ' archived' : '';
  return (
    <nav className="pagination" aria-label={archived ? 'Archived session pages' : 'Conversation pages'}>
      <button
        id={`previous-${scope}`}
        className="button ghost small"
        type="button"
        disabled={page === 1}
        onClick={() => setPage((value) => value - 1)}
      >
        Previous{suffix}
      </button>
      <span>{page}</span>
      <button
        id={`more-${scope}`}
        className="button ghost small"
        type="button"
        disabled={page * result.page_size >= result.total}
        onClick={() => setPage((value) => value + 1)}
      >
        Next{suffix}
      </button>
    </nav>
  );
}
function EmptyConversations({ archived, search }: { archived: boolean; search: string }) {
  return (
    <p id={archived ? 'archived-conversations-empty' : 'conversations-empty'} className="muted emptyList">
      {archived ? 'No archived sessions yet.' : `No sessions ${search ? 'match your search.' : 'yet.'}`}
    </p>
  );
}
function ConversationList({ state, archived = false }: { state: WorkspaceState; archived?: boolean }) {
  const conversations = archived ? state.archivedConversations : state.conversations;
  const { result, error, search } = conversations;
  return (
    <>
      <Feedback error={error} />
      {error && (
        <button type="button" className="textButton" onClick={state.refresh}>
          Retry
        </button>
      )}
      <div id={archived ? 'archived-conversations' : 'conversations'}>
        {!result && !error && <Loading label="Loading sessions…" />}
        {result?.sessions.length === 0 && <EmptyConversations archived={archived} search={search} />}
        {result?.sessions.map((session) => (
          <SessionRow key={session.id} session={session} state={state} />
        ))}
      </div>
      <Pagination conversations={conversations} />
    </>
  );
}
export function Automations({ state }: { state: WorkspaceState }) {
  if (!state.selectedId) return null;
  const owned = state.catalog.automations.filter((automation) => automation.agent_id === state.selectedId);
  return (
    <section className="automationNavigation">
      <h2>Automations</h2>
      <nav id="automation-session-groups" aria-label="Automations">
        {owned.map((automation) => (
          <div key={automation.id} className={`sessionRow ${state.id === automation.session_id ? 'selected' : ''}`}>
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
                  <span className="sessionSubtitle">{automation.enabled ? automation.schedule : 'Paused'}</span>
                </span>
              </Link>
              <RowActions label={`automation ${automation.job_name}`}>
                {(close) => (
                  <InlineDelete
                    id={`automation-${automation.id}`}
                    label={`automation ${automation.job_name}`}
                    prompt="Delete this automation? Its session will be preserved."
                    onDelete={async () => {
                      await api.deleteAutomation(automation.id);
                      close();
                      state.refresh();
                    }}
                  />
                )}
              </RowActions>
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
      <button className="iconButton mobileOnly" type="button" aria-label="Close menu" onClick={state.drawer.close}>
        <X size={18} />
      </button>
    </div>
  );
}
export function SessionSidebar({ state }: { state: WorkspaceState }) {
  return (
    <aside id="session-sidebar" className={`sessionSidebar ${state.drawer.open ? 'open' : ''}`} aria-label="Sessions">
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
            {state.selected?.name || 'Unassigned'} <span>sessions</span>
          </h2>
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
        <Feedback error={state.catalog.error || state.action.error} />
        <ConversationList state={state} />
        <section className="archivedSessions" aria-labelledby="archived-sessions-toggle">
          <button
            id="archived-sessions-toggle"
            type="button"
            className="textButton"
            aria-expanded={state.archivesOpen}
            aria-controls="archived-conversations"
            onClick={() => state.setArchivesOpen((open) => !open)}
          >
            <Archive size={13} aria-hidden="true" />
            Archived sessions
            <ChevronDown size={13} aria-hidden="true" />
          </button>
          {state.archivesOpen && <ConversationList state={state} archived />}
        </section>
      </div>
      <footer className="sidebarFooter">
        <Link id="project-settings-link" to="/settings">
          <Settings size={17} aria-hidden="true" /> Project settings
        </Link>
      </footer>
    </aside>
  );
}
