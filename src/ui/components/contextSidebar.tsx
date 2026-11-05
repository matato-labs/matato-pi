import { MessageSquare, Pencil, RotateCw, X } from 'lucide-react';

import { useRef, useState, type RefObject } from 'react';

import { api } from '../api.js';
import { AgentForm } from '../screens/agents.js';

import type { WorkspaceState } from '../hooks/useWorkspace.js';

import { Feedback, useResource } from './common.js';

import { agentInitials, Automations } from './navigation.js';

function AgentProfile({
  agent,
  editButton,
  onEdit,
}: {
  agent: WorkspaceState['selected'];
  editButton: RefObject<HTMLButtonElement | null>;
  onEdit: () => void;
}) {
  return (
    <section
      className="flex flex-col items-center px-2 pt-2 pb-6 text-center"
      aria-label="Bot profile"
    >
      <span
        className="grid size-16 shrink-0 place-items-center rounded-md text-xl font-semibold text-primary"
        aria-hidden="true"
      >
        {agent ? agentInitials(agent) : <MessageSquare size={28} />}
      </span>
      <h3 className="mt-3 mb-1 text-base font-semibold wrap-anywhere">
        {agent?.name || 'No bot selected'}
      </h3>
      {agent?.archived_at && <p className="mb-2 text-xs text-muted">Archived bot</p>}
      {!agent && <p className="mb-2 text-xs text-muted">Create a bot to start a conversation</p>}
      {agent && (
        <button
          ref={editButton}
          type="button"
          onClick={onEdit}
          aria-label="Edit bot"
          title="Edit bot"
          className="inline-flex size-8 items-center justify-center rounded-md text-muted hover:bg-base-content/10 hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary pointer-coarse:size-11"
        >
          <Pencil size={12} aria-hidden="true" />
        </button>
      )}
    </section>
  );
}

function BotInstructions({ agent }: { agent: NonNullable<WorkspaceState['selected']> }) {
  return (
    <details className="px-2 pt-4 text-xs text-muted">
      <summary className="cursor-pointer rounded text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
        Instructions
      </summary>
      <p className="mt-3 whitespace-pre-wrap wrap-anywhere">
        {agent.instructions || 'No custom instructions.'}
      </p>
    </details>
  );
}

/**
 * Render the selected agent's profile, instructions, and automation navigation.
 * @param props - Workspace selection, details panel state, and catalog feedback.
 * @returns The agent-details sidebar.
 */
export function ContextSidebar({ state }: { state: WorkspaceState }) {
  const agent = state.selected;

  return <BotDetails key={agent?.id ?? 'none'} state={state} />;
}

function BotDetails({ state }: { state: WorkspaceState }) {
  const agent = state.selected;
  const [editing, setEditing] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const models = useResource(api.models);
  const finishEditing = () => {
    setEditing(false);
    requestAnimationFrame(() => editButton.current?.focus());
  };

  return (
    <aside
      id="context-sidebar"
      className="col-start-3 row-start-1 m-3 ml-0 flex min-h-0 flex-col rounded-2xl bg-base-100 data-[open=false]:hidden max-[900px]:m-0 max-[900px]:rounded-none max-[900px]:fixed max-[900px]:inset-y-0 max-[900px]:right-0 max-[900px]:z-30 max-[900px]:w-[min(20rem,calc(100vw-3rem))]"
      data-open={state.details.open}
      aria-label="Bot details"
    >
      <header className="flex h-16 shrink-0 items-center justify-between px-4">
        <h2 className="m-0 text-xs font-semibold text-muted">Bot details</h2>
        <button
          type="button"
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-base-100 hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary pointer-coarse:size-11"
          aria-label="Close bot details"
          title="Close bot details"
          onClick={state.details.close}
        >
          <X size={12} aria-hidden="true" />
        </button>
      </header>
      <div className="min-h-0 overflow-y-auto px-4 py-6">
        {editing && agent ? (
          <AgentForm
            profile={agent}
            models={models.value?.models ?? []}
            modelsError={models.error}
            reload={state.refresh}
            onSaved={() => {
              state.refresh();
              finishEditing();
            }}
            onCancel={finishEditing}
          />
        ) : (
          <AgentProfile agent={agent} editButton={editButton} onEdit={() => setEditing(true)} />
        )}
        <Feedback error={state.catalog.error} />
        {state.catalog.error && (
          <button
            type="button"
            className="inline-flex size-8 items-center justify-center rounded-md text-muted hover:bg-base-content/10 hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary pointer-coarse:size-11"
            aria-label="Retry bot details"
            title="Retry bot details"
            onClick={state.refresh}
          >
            <RotateCw size={12} aria-hidden="true" />
          </button>
        )}
        {agent && (
          <>
            {!editing && <BotInstructions agent={agent} />}
            <Automations state={state} />
          </>
        )}
        {!agent && !state.catalog.error && (
          <p className="px-2 py-4 text-xs text-muted">
            Select a bot to see its instructions and automations.
          </p>
        )}
      </div>
    </aside>
  );
}
