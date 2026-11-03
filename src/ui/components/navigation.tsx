import { useEffect, useRef, useState, type ReactNode } from 'react';

import {
  Check,
  Clock3,
  CirclePause,
  MoreHorizontal,
  Settings,
  Trash2,
  Users,
  X,
} from 'lucide-react';

import { Link } from 'react-router-dom';

import { api } from '../api.js';

import type { WorkspaceState } from '../hooks/useWorkspace.js';

import { Feedback, useAction } from './common.js';
import { BotList } from './botNavigation.js';
import { WorkspaceSelector } from './workspaceSelector.js';

import { GroupsNavigation } from './groupsNavigation.js';

export { agentInitials } from './botNavigation.js';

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

/**
 * Render bot navigation and project settings access.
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
      <WorkspaceSelector />
      <div className="sidebarContent">
        <div className="sectionTitle">
          <h2>Bots</h2>
          <button
            className="iconButton mobileOnly"
            type="button"
            aria-label="Close menu"
            onClick={state.drawer.close}
          >
            <X size={18} />
          </button>
        </div>
        <Feedback error={state.catalog.error} />
        <BotList state={state} />
        <GroupsNavigation />
      </div>
      <footer className="sidebarFooter">
        <Link id="project-settings-link" to="/settings">
          <Settings size={17} aria-hidden="true" /> Settings
        </Link>
      </footer>
    </aside>
  );
}
