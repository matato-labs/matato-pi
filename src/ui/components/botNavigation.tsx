import { useState, type DragEvent } from 'react';

import { Bot, Check, ChevronDown, ChevronRight, FolderPlus, Star, X } from 'lucide-react';
import { Link } from 'react-router-dom';

import { api } from '../api.ts';
import { type Agent } from '../apiTypes.ts';
import type { WorkspaceState } from '../hooks/useWorkspace.ts';
import { Action, ActionLink } from './actions.tsx';
import { Feedback, useAction } from './common.tsx';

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
  const status = agent.is_working ? ' — Working' : agent.has_unread ? ' — New answer' : '';

  return (
    <Link
      id={`select-agent-${agent.id}`}
      to={`/?agent=${agent.id}`}
      aria-label={`${agent.name}${status}`}
      title={`${agent.name}${agent.archived_at ? ' (archived)' : ''}${status}`}
      aria-current={selected ? 'page' : undefined}
      className="mb-1 flex min-h-12 min-w-0 flex-1 items-center gap-2.5 rounded-md p-2.5 text-muted hover:text-base-content aria-[current=page]:bg-base-content/10 aria-[current=page]:text-base-content focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      data-unread={agent.has_unread}
      draggable={false}
    >
      <span
        className="grid size-8 shrink-0 place-items-center rounded-md text-xs font-semibold text-primary"
        aria-hidden="true"
      >
        {agentInitials(agent)}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-medium text-base-content">{agent.name}</span>
        {agent.archived_at && <span className="truncate text-[11px] text-muted">Archived</span>}
      </span>
      {status && (
        <span
          className={`size-2 shrink-0 rounded-full ${agent.is_working ? 'bg-orange-500' : 'bg-success'}`}
          aria-hidden="true"
        />
      )}
    </Link>
  );
}

function BotRow({
  agent,
  selected,
  pending,
}: {
  agent: Agent;
  selected: boolean;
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
      <BotLink agent={agent} selected={selected} />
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
        <Action
          className="w-full justify-start"
          iconOnly={false}
          label={name}
          icon={collapsed ? ChevronRight : ChevronDown}
          aria-expanded={!collapsed}
          aria-controls={`bot-group-${destination}`}
          onClick={() => setCollapsed(!collapsed)}
        />
      )}
      <div id={`bot-group-${destination}`} hidden={!main && collapsed}>
        {agents.map((agent) => (
          <BotRow
            key={agent.id}
            agent={agent}
            selected={agent.id === state.selectedId}
            pending={pending}
          />
        ))}
        {!agents.length && !main && (
          <p className="m-0 px-2.5 pt-1 pb-2.5 text-xs text-muted">
            No bots here. Change a bot’s category in its editor or drag it here.
          </p>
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
      <div className="mb-3 flex flex-wrap items-center gap-1">
        <CategoryCreator onCreated={state.refresh} />
        <ActionLink
          id="create-agent-link"
          to="/agents/new"
          label="Create a bot"
          icon={Bot}
          iconOnly
        />
      </div>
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
          className="my-2 flex w-full items-center gap-1"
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
          <Action
            type="submit"
            label="Add"
            icon={Check}
            disabled={action.pending || !name.trim()}
          />
          <Action
            label="Cancel category"
            icon={X}
            disabled={action.pending}
            onClick={() => setCreating(false)}
          />
        </form>
      ) : (
        <Action label="Add category" icon={FolderPlus} iconOnly onClick={() => setCreating(true)} />
      )}
    </>
  );
}
