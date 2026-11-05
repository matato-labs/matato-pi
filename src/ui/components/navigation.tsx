import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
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
import { Action, ActionLink } from './actions.js';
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
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  return (
    <div
      className="relative"
      ref={menu}
      data-action-menu-open={open}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
      onBlur={(event) => {
        if (event.relatedTarget) {
          if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
          return;
        }
        requestAnimationFrame(() => {
          if (!menu.current?.contains(document.activeElement)) setOpen(false);
        });
      }}
    >
      <Action
        ref={trigger}
        label="More"
        aria-label={`Actions for ${label}`}
        icon={MoreHorizontal}
        iconOnly
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="max-w-28 break-words"
      />
      {open && (
        <div className="absolute top-full right-0 z-40 mt-1 flex min-w-56 flex-col rounded-lg bg-base-100 p-2 shadow-lg">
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
  const restoring = useRef(false);
  useLayoutEffect(() => {
    if (confirm || !restoring.current) return;
    restoring.current = false;
    document.getElementById(`delete-${id}`)?.focus();
  }, [confirm, id]);
  if (!confirm)
    return (
      <Action
        id={`delete-${id}`}
        label="Delete"
        aria-label={`Delete ${label}`}
        icon={Trash2}
        appearance="danger"
        onClick={() => setConfirm(true)}
      />
    );

  return (
    <div className="flex min-w-0 flex-col gap-2 text-sm">
      <p>{prompt}</p>
      <div className="flex flex-wrap gap-1">
        <Action
          id={`confirm-delete-${id}`}
          label="Delete"
          aria-label={`Confirm deletion of ${label}`}
          icon={Check}
          appearance="danger"
          aria-busy={action.pending}
          onClick={() => void action.run(onDelete)}
        />
        <Action
          label="Cancel deletion"
          icon={X}
          autoFocus
          disabled={action.pending}
          onClick={() => {
            restoring.current = true;
            setConfirm(false);
          }}
        />
      </div>
      <Feedback error={action.error} />
    </div>
  );
}

type AutomationRowProps = {
  automation: Automation;
  state: WorkspaceState;
  editing: boolean;
  onEdit: () => void;
  onFinished: () => void;
  onNotice: (notice: string) => void;
};

function AutomationRow({
  automation,
  state,
  editing,
  onEdit,
  onFinished,
  onNotice,
}: AutomationRowProps) {
  const metadata = `automation-${automation.id}-metadata`;
  return (
    <div
      className={`mb-1 rounded-md ${state.id === automation.session_id ? 'bg-base-content/5' : ''}`}
    >
      <div className="flex flex-wrap items-center gap-1 px-1 py-1">
        <Link
          id={`automation-${automation.id}`}
          to={`/sessions/${encodeURIComponent(automation.session_id)}`}
          aria-current={state.id === automation.session_id ? 'page' : undefined}
          title={automation.job_name}
          aria-label={automation.job_name}
          aria-describedby={metadata}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-2 [@media(pointer:coarse)]:basis-full"
        >
          {automation.enabled ? (
            <Clock3 size={16} aria-hidden="true" />
          ) : (
            <CirclePause size={16} aria-hidden="true" />
          )}
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-sm font-medium wrap-anywhere">{automation.job_name}</span>
            <span id={metadata} className="text-xs text-muted">
              <span>{automation.enabled ? 'Enabled' : 'Paused'}</span> ·{' '}
              {scheduleDescription(automation.schedule)}
            </span>
          </span>
        </Link>
        {!state.selected?.archived_at && (
          <>
            <Action
              id={`edit-automation-${automation.id}`}
              label="Edit"
              aria-label={`Edit automation ${automation.job_name}`}
              icon={Pencil}
              iconOnly
              aria-expanded={editing}
              onClick={onEdit}
              className="max-w-28 break-words"
            />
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
                    onNotice('Automation deleted. The conversation was preserved.');
                    requestAnimationFrame(() => document.getElementById('new-automation')?.focus());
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
          onSaved={(notice) => {
            state.refresh();
            onNotice(notice);
            onFinished();
          }}
          onCancel={onFinished}
        />
      )}
    </div>
  );
}

export function Automations({ state }: { state: WorkspaceState }) {
  const [editingId, setEditingId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState('');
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
      <p role="status" className="px-2 text-sm text-muted">
        {notice}
      </p>
      {!state.selected?.archived_at && !creating && (
        <Action
          id="new-automation"
          label="New automation"
          icon={Plus}
          onClick={() => {
            setNotice('');
            setEditingId(null);
            setCreating(true);
          }}
        />
      )}
      {creating && !state.selected?.archived_at && (
        <AutomationEditor
          agentId={state.selectedId}
          onSaved={(message) => {
            state.refresh();
            setNotice(message);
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
              setNotice('');
              setCreating(false);
              setEditingId(editingId === automation.id ? null : automation.id);
            }}
            onFinished={finishEditing}
            onNotice={setNotice}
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
        <ActionLink to="/agents/new" label="New bot" icon={Plus} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 py-4">
        <div className="mb-3 flex items-center justify-between px-1.5">
          <h2 className="m-0 text-xs font-semibold text-muted">Bots</h2>
          <Action
            label="Close menu"
            icon={X}
            iconOnly
            className="min-[900px]:hidden"
            onClick={state.drawer.close}
          />
        </div>
        <Feedback error={state.catalog.error} />
        <BotList state={state} />
      </div>
      <footer className="space-y-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-1">
          <ActionLink id="project-settings-link" to="/settings" label="Settings" icon={Settings} />
          <WorkspaceSelector />
        </div>
      </footer>
    </aside>
  );
}
