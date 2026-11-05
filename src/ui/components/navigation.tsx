import { useEffect, useRef, useState, type ReactNode } from 'react';

import {
  Check,
  Clock3,
  CirclePause,
  MoreHorizontal,
  Settings,
  Trash2,
  Plus,
  Pencil,
  X,
} from 'lucide-react';

import { Link } from 'react-router-dom';

import { api, type Automation } from '../api.js';

import type { WorkspaceState } from '../hooks/useWorkspace.js';

import { Feedback, useAction } from './common.js';
import { BotList } from './botNavigation.js';
import { WorkspaceSelector } from './workspaceSelector.js';
import { AutomationEditor } from './automationEditor.js';
import { scheduleDescription } from './automationSchedule.js';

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
      className="relative"
      ref={menu}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted hover:bg-base-100 hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        aria-label={`Actions for ${label}`}
        title={`Actions for ${label}`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <MoreHorizontal size={12} aria-hidden="true" />
      </button>
      {open && (
        <div className="absolute top-[calc(100%+0.25rem)] right-0 z-40 flex min-w-11 flex-col rounded-lg bg-base-100 p-1 shadow-lg [&>button]:justify-start [&>button]:rounded [&>button]:px-2.5 [&>button]:py-2 [&>button:hover]:bg-base-200">
          {children(close)}
        </div>
      )}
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
        className="inline-flex min-h-11 items-center gap-1.5 rounded px-2 text-sm text-muted hover:text-base-content hover:underline hover:underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        aria-label={`Delete ${label}`}
        title={`Delete ${label}`}
        onClick={() => setConfirm(true)}
      >
        <Trash2 size={16} aria-hidden="true" /> Delete
      </button>
    );

  return (
    <div className="flex min-w-56 flex-wrap items-center gap-1 px-2 py-1.5 text-xs text-error [&>span]:basis-full [&>p]:basis-full">
      <span>{prompt}</span>
      <button
        id={`confirm-delete-${id}`}
        className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-md px-3 text-sm text-error hover:bg-error/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-45"
        type="button"
        aria-label={`Confirm deletion of ${label}`}
        title={`Confirm deletion of ${label}`}
        disabled={action.pending}
        onClick={() => void action.run(onDelete)}
      >
        <Check size={16} aria-hidden="true" /> Delete
      </button>
      <button
        className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-md px-3 text-sm text-muted hover:bg-base-100 hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        type="button"
        aria-label="Cancel deletion"
        title="Cancel deletion"
        onClick={() => setConfirm(false)}
      >
        <X size={16} aria-hidden="true" /> Cancel
      </button>
      <Feedback error={action.error} />
    </div>
  );
}

function AutomationRow({
  automation,
  state,
  editing,
  onEdit,
  onFinished,
}: {
  automation: Automation;
  state: WorkspaceState;
  editing: boolean;
  onEdit: () => void;
  onFinished: () => void;
}) {
  return (
    <div
      className={`mb-1 rounded-2xl ${state.id === automation.session_id ? 'bg-base-content/8 text-base-content' : 'text-muted'}`}
    >
      <div className="flex items-center gap-1 px-1.5 py-1">
        <Link
          id={`automation-${automation.id}`}
          to={`/sessions/${encodeURIComponent(automation.session_id)}`}
          aria-current={state.id === automation.session_id ? 'page' : undefined}
          title={automation.job_name}
          aria-label={automation.job_name}
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-3 py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary [&>svg]:shrink-0"
        >
          {automation.enabled ? (
            <Clock3 size={16} className="text-success" aria-hidden="true" />
          ) : (
            <CirclePause size={16} aria-hidden="true" />
          )}
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-base-content">{automation.job_name}</span>
            <span className="text-xs text-muted">
              {automation.enabled ? scheduleDescription(automation.schedule) : 'Paused'}
            </span>
          </span>
        </Link>
        {!state.selected?.archived_at && (
          <>
            <button
              id={`edit-automation-${automation.id}`}
              type="button"
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted hover:bg-base-100 hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              aria-label={`Edit automation ${automation.job_name}`}
              title={`Edit automation ${automation.job_name}`}
              aria-expanded={editing}
              onClick={onEdit}
            >
              <Pencil size={16} aria-hidden="true" />
            </button>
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
          </>
        )}
      </div>
      {editing && !state.selected?.archived_at && (
        <AutomationEditor
          automation={automation}
          agentId={automation.agent_id}
          onSaved={() => {
            state.refresh();
            onFinished();
          }}
          onCancel={onFinished}
        />
      )}
    </div>
  );
}

/**
 * List the selected agent's scheduled conversations and deletion controls.
 * @param props - Workspace selection, catalog, and refresh callback.
 * @returns Automation navigation, or null when no agent is selected.
 */
export function Automations({ state }: { state: WorkspaceState }) {
  const [editingId, setEditingId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const finishCreating = () => {
    setCreating(false);
    requestAnimationFrame(() => document.getElementById('new-automation')?.focus());
  };
  const finishEditing = () => {
    const id = editingId;
    setEditingId(null);
    requestAnimationFrame(() => document.getElementById(`edit-automation-${id}`)?.focus());
  };

  if (!state.selectedId) return null;

  const owned = state.catalog.automations.filter(
    (automation) => automation.agent_id === state.selectedId,
  );

  return (
    <section className="mt-5 pt-4">
      <h2 className="m-0 px-2 pb-2 text-sm font-semibold">Automations</h2>
      {!state.selected?.archived_at && !creating && (
        <button
          id="new-automation"
          type="button"
          className="mb-2 inline-flex min-h-11 items-center gap-2 rounded-md px-2 text-sm font-medium hover:bg-base-content/10"
          onClick={() => {
            setEditingId(null);
            setCreating(true);
          }}
        >
          <Plus size={16} aria-hidden="true" /> New automation
        </button>
      )}
      {creating && !state.selected?.archived_at && (
        <AutomationEditor
          agentId={state.selectedId}
          onSaved={() => {
            state.refresh();
            finishCreating();
          }}
          onCancel={finishCreating}
        />
      )}
      <nav id="automation-session-groups" aria-label="Automations">
        {owned.map((automation) => (
          <AutomationRow
            key={automation.id}
            automation={automation}
            state={state}
            editing={editingId === automation.id}
            onEdit={() => {
              setCreating(false);
              setEditingId(editingId === automation.id ? null : automation.id);
            }}
            onFinished={finishEditing}
          />
        ))}
        {!owned.length && !creating && (
          <p className="px-2 py-3 text-xs leading-relaxed text-muted">
            <span>No automations yet.</span> Schedule a task for this bot to run in its own
            conversation.
          </p>
        )}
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
      className="col-start-1 row-start-1 m-3 mr-0 flex min-h-0 flex-col rounded-2xl bg-base-100 max-[900px]:m-0 max-[900px]:rounded-none max-[900px]:fixed max-[900px]:inset-y-0 max-[900px]:left-0 max-[900px]:z-30 max-[900px]:w-[min(17rem,calc(100vw-3rem))] max-[900px]:data-[open=false]:hidden"
      data-open={state.drawer.open}
      aria-label="Sessions"
    >
      <div className="flex h-16 shrink-0 items-center justify-between px-4 font-semibold tracking-tight">
        <span>Matato Pi</span>
        <Link
          className="inline-flex items-center gap-1.5 rounded p-1 text-xs text-muted hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          to="/agents/new"
          aria-label="New bot"
        >
          <Plus size={16} aria-hidden="true" /> New bot
        </Link>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 py-4">
        <div className="mb-3 flex items-center justify-between px-1.5">
          <h2 className="m-0 truncate text-xs font-semibold text-muted">Bots</h2>
          <button
            className="hidden size-11 shrink-0 items-center justify-center rounded-md text-muted hover:bg-base-100 hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary max-[900px]:inline-flex"
            type="button"
            aria-label="Close menu"
            title="Close menu"
            onClick={state.drawer.close}
          >
            <X size={18} />
          </button>
        </div>
        <Feedback error={state.catalog.error} />
        <BotList state={state} />
      </div>
      <footer className="space-y-3 px-4 py-3">
        <div className="flex items-center gap-1">
          <Link
            id="project-settings-link"
            to="/settings"
            aria-label="Settings"
            title="Settings"
            className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-md px-2 text-sm text-muted hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <Settings size={16} aria-hidden="true" /> Settings
          </Link>
          <WorkspaceSelector />
        </div>
      </footer>
    </aside>
  );
}
