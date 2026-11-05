import { useState, type DragEvent } from 'react';

import { ChevronDown, ChevronRight, Plus, Star, X } from 'lucide-react';
import { Link } from 'react-router-dom';

import { api, type Agent } from '../api.js';
import type { WorkspaceState } from '../hooks/useWorkspace.js';
import { Feedback, useAction } from './common.js';

/** Return an explicit avatar label or up to two initials from the agent name. */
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

const dragType = 'application/x-matato-pi';

function BotLink({ agent, selected }: { agent: Agent; selected: boolean }) {
  return (
    <Link
      id={`select-agent-${agent.id}`}
      to={`/?agent=${agent.id}`}
      aria-label={`${agent.name}${agent.has_unread ? ' — New answer' : ''}`}
      title={`${agent.name}${agent.archived_at ? ' (archived)' : ''}`}
      aria-current={selected ? 'page' : undefined}
      className="mb-1 flex min-h-12 min-w-0 flex-1 items-center gap-2.5 rounded-full p-2.5 text-muted hover:bg-base-content/5 aria-[current=page]:bg-base-content/10 aria-[current=page]:text-base-content data-[unread=true]:bg-warning/10 data-[unread=true]:hover:bg-warning/15 data-[unread=true]:aria-[current=page]:bg-warning/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      data-unread={agent.has_unread}
      draggable={false}
    >
      <span
        className="grid size-8 shrink-0 place-items-center rounded-full bg-base-100 text-xs font-semibold text-primary"
        aria-hidden="true"
      >
        {agentInitials(agent)}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-medium text-base-content">{agent.name}</span>
        {agent.archived_at && <span className="truncate text-[11px] text-muted">Archived</span>}
      </span>
      {agent.has_unread && (
        <span className="size-2 shrink-0 rounded-full bg-warning" aria-hidden="true" />
      )}
    </Link>
  );
}

function BotRow({
  agent,
  state,
  move,
  pending,
}: {
  agent: Agent;
  state: WorkspaceState;
  move: (id: number, destination: string) => void;
  pending: boolean;
}) {
  return (
    <div
      className="flex items-center gap-0.5"
      draggable={!pending}
      onDragStart={(event) => {
        event.dataTransfer.setData(dragType, String(agent.id));
        event.dataTransfer.effectAllowed = 'move';
      }}
    >
      <BotLink agent={agent} selected={agent.id === state.selectedId} />
      <select
        className="h-8 w-8 shrink-0 cursor-pointer rounded border-0 bg-transparent p-0 text-[0px] text-muted hover:bg-base-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-45 [&>option]:bg-base-100 [&>option]:text-sm [&>option]:text-base-content"
        aria-label={`Move ${agent.name} to`}
        title={`Move ${agent.name} to`}
        value={agent.is_main ? 'main' : String(agent.bot_group_id ?? 'ungrouped')}
        disabled={pending}
        onChange={(event) => move(agent.id, event.target.value)}
      >
        <option value="main">Main Bots</option>
        <option value="ungrouped">Ungrouped</option>
        {state.catalog.groups.map((group) => (
          <option key={group.id} value={group.id}>
            {group.name}
          </option>
        ))}
      </select>
    </div>
  );
}

function BotSection({
  name,
  destination,
  agents,
  state,
  move,
  pending,
  main = false,
}: {
  name: string;
  destination: string;
  agents: Array<Agent>;
  state: WorkspaceState;
  move: (id: number, destination: string) => void;
  pending: boolean;
  main?: boolean;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const drop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragOver(false);
    const id = Number(event.dataTransfer.getData(dragType));

    if (!pending && state.catalog.agents.some((agent) => agent.id === id)) move(id, destination);
  };

  return (
    <section
      className="mb-3.5 rounded-lg outline outline-transparent data-[drop-target=true]:bg-base-content/8 data-[drop-target=true]:outline-muted"
      data-drop-target={dragOver}
      aria-label={name}
      onDragOver={(event) => {
        if (pending || !event.dataTransfer.types.includes(dragType)) return;

        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        setDragOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(false);
      }}
      onDrop={drop}
    >
      {main ? (
        <h3 className="m-0 flex min-h-9 w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-xs font-semibold text-muted">
          <Star size={13} aria-hidden="true" />
          {name}
        </h3>
      ) : (
        <button
          type="button"
          className="group m-0 flex min-h-9 w-full items-center gap-1.5 rounded px-2.5 py-1.5 text-left text-xs font-semibold text-muted hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          aria-label={name}
          aria-expanded={!collapsed}
          aria-controls={`bot-group-${destination}`}
          onClick={() => setCollapsed(!collapsed)}
        >
          {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
          {name}
        </button>
      )}
      <div id={`bot-group-${destination}`} hidden={!main && collapsed}>
        {agents.map((agent) => (
          <BotRow key={agent.id} agent={agent} state={state} move={move} pending={pending} />
        ))}
        {!agents.length && !main && (
          <p className="m-0 px-2.5 pt-1 pb-2.5 text-xs text-muted">Drop bots here.</p>
        )}
      </div>
    </section>
  );
}

/** Render persistent bot categories, main bots, and inline category creation. */
export function BotList({ state }: { state: WorkspaceState }) {
  const action = useAction();
  const move = (id: number, destination: string) =>
    void action.run(async () => {
      await api.moveBot(
        id,
        /^\d+$/.test(destination) ? Number(destination) : null,
        destination === 'main',
      );
      state.refresh();
    });
  const sections = [
    { name: 'Main Bots', destination: 'main', main: true },
    ...state.catalog.groups.map((group) => ({
      name: group.name,
      destination: String(group.id),
      main: false,
    })),
    { name: 'Ungrouped', destination: 'ungrouped', main: false },
  ];

  return (
    <nav id="bot-list" aria-label="Bots">
      {sections.map((section) => (
        <BotSection
          key={section.destination}
          {...section}
          state={state}
          move={move}
          pending={action.pending}
          agents={state.catalog.agents.filter((agent) =>
            section.main
              ? agent.is_main
              : !agent.is_main && String(agent.bot_group_id ?? 'ungrouped') === section.destination,
          )}
        />
      ))}
      <Feedback error={action.error} />
      <CategoryCreator onCreated={state.refresh} />
      <Link
        id="create-agent-link"
        to="/agents/new"
        aria-label="Create a bot"
        title="Create a bot"
        className="mb-1 flex min-h-11 items-center gap-2.5 rounded-lg p-2.5 text-xs text-muted hover:bg-base-content/5 hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      >
        <Plus size={18} aria-hidden="true" /> Create a bot
      </Link>
    </nav>
  );
}

function CategoryCreator({ onCreated }: { onCreated: () => void }) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const action = useAction();

  return (
    <>
      <Feedback error={action.error} />
      {creating ? (
        <form
          className="my-2 flex items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            void action.run(async () => {
              await api.createBotGroup(name.trim());
              setName('');
              setCreating(false);
              onCreated();
            });
          }}
        >
          <input
            autoFocus
            className="min-w-0 w-full rounded-lg bg-base-100 p-2 text-xs text-base-content placeholder:text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            aria-label="Category name"
            placeholder="Category name"
            maxLength={80}
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                setCreating(false);
              }
            }}
          />
          <button
            type="submit"
            className="inline-flex items-center gap-1 rounded p-1 text-xs text-muted hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-45"
            disabled={action.pending || !name.trim()}
          >
            Add
          </button>
          <button
            type="button"
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-base-100 hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-45"
            aria-label="Cancel category"
            disabled={action.pending}
            onClick={() => setCreating(false)}
          >
            <X size={14} />
          </button>
        </form>
      ) : (
        <button
          type="button"
          className="mb-1 flex min-h-11 w-full items-center gap-2.5 rounded-lg p-2.5 text-xs text-muted hover:bg-base-content/5 hover:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          onClick={() => setCreating(true)}
        >
          <Plus size={16} aria-hidden="true" />
          Add category
        </button>
      )}
    </>
  );
}
