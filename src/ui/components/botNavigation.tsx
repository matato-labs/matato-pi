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

const dragType = 'application/x-pi-bot';

function BotLink({ agent, selected }: { agent: Agent; selected: boolean }) {
  return (
    <Link
      id={`select-agent-${agent.id}`}
      to={`/?agent=${agent.id}`}
      aria-label={`${agent.name}${agent.has_unread ? ' — New answer' : ''}`}
      title={`${agent.name}${agent.archived_at ? ' (archived)' : ''}`}
      aria-current={selected ? 'page' : undefined}
      className={`botLink ${selected ? 'selected' : ''} ${agent.has_unread ? 'unread' : ''}`}
      draggable={false}
    >
      <span className="sessionAvatar" aria-hidden="true">
        {agentInitials(agent)}
      </span>
      <span className="sessionSummary">
        <span className="sessionTitle">{agent.name}</span>
        {agent.archived_at && <span className="sessionSubtitle">Archived</span>}
      </span>
      {agent.has_unread && <span className="unreadDot" aria-hidden="true" />}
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
      className="botRow"
      draggable={!pending}
      onDragStart={(event) => {
        event.dataTransfer.setData(dragType, String(agent.id));
        event.dataTransfer.effectAllowed = 'move';
      }}
    >
      <BotLink agent={agent} selected={agent.id === state.selectedId} />
      <select
        className="botMove"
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
      className={`botGroup ${dragOver ? 'dropTarget' : ''}`}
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
        <h3 className="botGroupHeading">
          <Star size={13} aria-hidden="true" />
          {name}
          <span>{agents.length}</span>
        </h3>
      ) : (
        <button
          type="button"
          className="botGroupHeading"
          aria-label={name}
          aria-expanded={!collapsed}
          aria-controls={`bot-group-${destination}`}
          onClick={() => setCollapsed(!collapsed)}
        >
          {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
          {name}
          <span>{agents.length}</span>
        </button>
      )}
      <div id={`bot-group-${destination}`} hidden={!main && collapsed}>
        {agents.map((agent) => (
          <BotRow key={agent.id} agent={agent} state={state} move={move} pending={pending} />
        ))}
        {!agents.length && (
          <p className="botGroupEmpty">{main ? 'Move important bots here.' : 'Drop bots here.'}</p>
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
        aria-label="Create agent"
        title="Create agent"
        className="botLink createBot"
      >
        <Plus size={18} aria-hidden="true" /> Create agent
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
          className="botGroupForm"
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
          <button type="submit" className="textButton" disabled={action.pending || !name.trim()}>
            Add
          </button>
          <button
            type="button"
            className="iconButton"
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
          className="botLink createBot botAddCategory"
          onClick={() => setCreating(true)}
        >
          <Plus size={16} aria-hidden="true" />
          Add category
        </button>
      )}
    </>
  );
}
