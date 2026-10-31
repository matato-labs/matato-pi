import { MessageSquare, Settings, X } from 'lucide-react';

import { Link } from 'react-router-dom';

import type { WorkspaceState } from '../hooks/useWorkspace.js';

import { Feedback } from './common.js';

import { agentInitials, Automations } from './navigation.js';

function AgentProfile({ agent }: { agent: WorkspaceState['selected'] }) {
  return (
    <section className="agentProfile" aria-label="Agent profile">
      <span className="profileAvatar" aria-hidden="true">
        {agent ? agentInitials(agent) : <MessageSquare size={28} />}
      </span>
      <h3>{agent?.name || 'No agent selected'}</h3>
      <p className="muted">
        {agent
          ? agent.archived_at
            ? 'Archived agent'
            : 'Personal agent'
          : 'Create an agent to start a conversation'}
      </p>
      {agent && (
        <Link className="textButton" to={`/agents/${agent.id}/edit`}>
          <Settings size={14} aria-hidden="true" /> Edit agent
        </Link>
      )}
    </section>
  );
}

/**
 * Render the selected agent's profile, instructions, and automation navigation.
 * @param props - Workspace selection, details panel state, and catalog feedback.
 * @returns The agent-details sidebar.
 */
export function ContextSidebar({ state }: { state: WorkspaceState }) {
  const agent = state.selected;

  return (
    <aside
      id="context-sidebar"
      className={`contextSidebar ${state.details.open ? 'open' : ''}`}
      aria-label="Agent details"
    >
      <header className="contextHeader">
        <h2>Agent details</h2>
        <button
          type="button"
          className="iconButton"
          aria-label="Close agent details"
          onClick={state.details.close}
        >
          <X size={18} />
        </button>
      </header>
      <div className="contextContent">
        <AgentProfile agent={agent} />
        <Feedback error={state.catalog.error} />
        {state.catalog.error && (
          <button type="button" className="textButton" onClick={state.refresh}>
            Retry agent details
          </button>
        )}
        {agent && (
          <>
            <details className="agentInstructions">
              <summary>Instructions</summary>
              <p className="prewrap">{agent.instructions || 'No custom instructions.'}</p>
            </details>
            <Automations state={state} />
          </>
        )}
        {!agent && !state.catalog.error && (
          <p className="contextHint muted">
            Select an agent to see its instructions and automations.
          </p>
        )}
      </div>
    </aside>
  );
}
