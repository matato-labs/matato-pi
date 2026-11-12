import { MessageSquare, Pencil, RotateCw, X } from 'lucide-react';

import { useRef, useState, type RefObject, type Dispatch, type SetStateAction } from 'react';

import { api } from '../api.ts';
import type { SessionView } from '../apiTypes.ts';
import { AgentForm } from '../screens/agents.tsx';

import type { WorkspaceState } from '../hooks/useWorkspace.ts';
import { clearConversationDraft } from '../hooks/useConversation.ts';

import { Action, SidebarActionsContext } from './actions.tsx';
import { Feedback, useResource } from './common.tsx';
import { DetailsResize } from './detailsResize.tsx';
import { Webhooks } from './webhooks.tsx';

import { agentInitials, Automations } from './navigation.tsx';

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
    <section className="flex items-center gap-3 px-2 pt-2 pb-6" aria-label="Bot profile">
      <span
        className="grid size-10 shrink-0 place-items-center rounded-md bg-base-200 text-sm font-semibold text-primary"
        aria-hidden="true"
      >
        {agent ? agentInitials(agent) : <MessageSquare size={28} />}
      </span>
      <div className="min-w-0 flex-1">
        <h3 className="text-base font-semibold wrap-anywhere">
          {agent?.name || 'No bot selected'}
        </h3>
        {agent?.archived_at && <p className="text-xs text-muted">Archived bot</p>}
        {!agent && <p className="text-xs text-muted">Create a bot to start a conversation</p>}
      </div>
      {agent && <Action ref={editButton} label="Edit bot" icon={Pencil} onClick={onEdit} />}
    </section>
  );
}

function BotInstructions({ agent }: { agent: NonNullable<WorkspaceState['selected']> }) {
  return (
    <details className="px-2 pt-4 text-sm text-muted">
      <summary className="min-h-11 cursor-pointer rounded py-3 text-base-content hover:bg-base-content/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
        Instructions
      </summary>
      <p className="mt-3 whitespace-pre-wrap wrap-anywhere">
        {agent.instructions || 'No custom instructions.'}
      </p>
    </details>
  );
}

function TokenUsage({ usage }: { usage: SessionView['token_usage'] }) {
  if (!usage) return null;

  return (
    <section className="px-2 pt-4 pb-2" aria-label="Token usage">
      <h3 className="text-sm font-semibold">Token usage</h3>
      <p className="mt-1 text-xs text-muted">Current Pi session</p>
      <dl className="mt-3 grid grid-cols-[1fr_auto] gap-x-3 gap-y-2 text-xs">
        <dt className="text-muted">Total reported</dt>
        <dd className="text-right tabular-nums">{usage.total_tokens.toLocaleString()}</dd>
        <dt className="text-muted">Context estimate</dt>
        <dd className="text-right tabular-nums">
          {usage.context_tokens.toLocaleString()}
          {usage.context_limit !== null && ` / ${usage.context_limit.toLocaleString()}`}
        </dd>
        <dt className="text-muted">Rotation limit</dt>
        <dd className="text-right tabular-nums">
          {usage.rotation_limit?.toLocaleString() ?? 'Unknown'}
        </dd>
      </dl>
    </section>
  );
}

type ContextSidebarProps = {
  state: WorkspaceState;
  width: number;
  onResize: Dispatch<SetStateAction<number>>;
  tokenUsage?: SessionView['token_usage'];
};

/**
 * Render the selected agent's profile, instructions, and automation navigation.
 * @param props - Workspace selection, details panel state, and resize controls.
 * @returns The agent-details sidebar.
 */
export function ContextSidebar({ state, width, onResize, tokenUsage }: ContextSidebarProps) {
  const agent = state.selected;

  return (
    <SidebarActionsContext value={true}>
      <BotDetails
        key={agent?.id ?? 'none'}
        state={state}
        width={width}
        onResize={onResize}
        tokenUsage={tokenUsage}
      />
    </SidebarActionsContext>
  );
}

function BotDetails({ state, width, onResize, tokenUsage }: ContextSidebarProps) {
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
      className="relative col-start-3 row-start-1 flex min-h-0 min-w-0 flex-col border-l border-base-content/15 bg-base-100 data-[open=false]:hidden max-[900px]:fixed max-[900px]:inset-y-0 max-[900px]:right-0 max-[900px]:z-30 max-[900px]:w-[min(20rem,calc(100vw-3rem))]"
      data-open={state.details.open}
      aria-label="Bot details"
    >
      <DetailsResize width={width} onResize={onResize} />
      <header className="flex h-16 shrink-0 items-center justify-between px-4">
        <h2 className="m-0 text-xs font-semibold text-muted">Bot details</h2>
        <Action label="Close bot details" icon={X} onClick={state.details.close} />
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
            onDeleted={() => {
              if (state.id) clearConversationDraft(state.id);
            }}
            inline
          />
        ) : (
          <AgentProfile agent={agent} editButton={editButton} onEdit={() => setEditing(true)} />
        )}
        <Feedback error={state.catalog.error} />
        {state.catalog.error && (
          <Action label="Retry bot details" icon={RotateCw} onClick={state.refresh} />
        )}
        {agent && (
          <>
            <TokenUsage usage={tokenUsage} />
            {!editing && <BotInstructions agent={agent} />}
            <Automations state={state} />
            <Webhooks agentId={agent.id} archived={!!agent.archived_at} />
          </>
        )}
        {!agent && !state.catalog.error && (
          <p className="px-2 py-4 text-xs text-muted">
            Select a bot to see its instructions, automations, and webhooks.
          </p>
        )}
      </div>
    </aside>
  );
}
