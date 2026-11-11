import type { AgentsService } from '../domain/agents/index.ts';
import type { SettingsService } from '../domain/settings/index.ts';
import { thinkingLevels } from '../domain/settings/index.ts';
import type { AgentProfile, Sessions, Turn } from '../domain/sessions/index.ts';
import {
  BotTurnRejectedError,
  type BotAgentsPort,
  type BotSessionsPort,
  type BotTurn,
} from '../domain/botMessages/index.ts';
import type { ChannelSecrets, ChannelSessions, ChannelTurn } from '../channel/types.ts';

import type { Provider } from '../channel/connectionTypes.ts';
import type { SubscriptionsOptions } from '../domain/subscriptions/index.ts';

/** Submit durable subscription events directly to the owner's standing conversation. */
export function subscriptionSessions(sessions: Sessions): SubscriptionsOptions['sessions'] {
  return {
    submit: (ownerId, sourceKey, input) => {
      const session = sessions.forAgent(ownerId);

      if (!session) throw new Error('Subscription owner session is missing');

      return sessions.submitTurn(session.id, sourceKey, 'subscription', input);
    },
    getTurn: sessions.getTurn,
  };
}

/**
 * Create a bot agent with a provider name that does not collide with existing agents.
 * @param agents - Agent service, including archived agents in the name check.
 * @param provider - Provider used to choose the base bot name.
 * @returns The new agent ID.
 * @throws If agent creation or persistence fails.
 */
export function provisionChannelBot(agents: AgentsService, provider: Provider): number {
  const base = provider === 'telegram' ? 'Telegram bot' : 'Discord bot';
  const names = new Set(agents.list({ includeArchived: true }).map((agent) => agent.name));
  let name = base;
  for (let suffix = 2; names.has(name); suffix++) name = `${base} ${suffix}`;
  return agents.create({ name }).id;
}

/**
 * Adapt a stored agent to a session profile with a validated thinking level.
 * @param agents - Agent service to query.
 * @param id - Agent ID.
 * @returns The session profile, or null when the agent does not exist.
 */
export function sessionAgent(agents: AgentsService, id: number): AgentProfile | null {
  const agent = agents.get(id);
  if (!agent) return null;
  return {
    ...agent,
    thinking_level: thinkingLevels.find((level) => level === agent.thinking_level) ?? null,
  };
}

/**
 * Adapt agent records to the bot-message port's field names.
 * @param agents - Agent service to query.
 * @returns Bot agent lookup and listing operations.
 */
export function botAgents(agents: AgentsService): BotAgentsPort {
  return {
    /**
     * Find an agent, including its archive status.
     * @param id - Agent ID.
     * @returns The adapted agent, or null when missing.
     */
    get: (id) => {
      const agent = agents.get(id);
      return agent ? { ...agent, archivedAt: agent.archived_at } : null;
    },

    /**
     * List active and archived agents for bot-message validation.
     * @returns Adapted agent records.
     */
    list: () =>
      agents
        .list({ includeArchived: true })
        .map((agent) => ({ ...agent, archivedAt: agent.archived_at })),
  };
}

function botTurn(turn: Turn): BotTurn {
  return {
    id: turn.id,
    sessionId: turn.session_id,
    sourceKey: turn.source_key,
    sourceKind: turn.source_kind,
    input: turn.input,
    status: turn.status,
    result: turn.result,
    error: turn.error,
    response: turn.response
      ? {
          success: turn.response.success,
          ...(turn.response.data?.disposition
            ? { data: { disposition: turn.response.data.disposition } }
            : {}),
        }
      : null,
    insertedAt: turn.inserted_at,
    updatedAt: turn.updated_at,
  };
}

/**
 * Adapt session and turn operations to the bot-message port.
 * @param sessions - Session service that owns runtime and turn validation.
 * @returns Bot-message session operations using camel-case identifiers.
 */
export function botSessions(sessions: Sessions): BotSessionsPort {
  return {
    /**
     * Find a session by ID.
     * @param id - Session ID.
     * @returns The adapted session, or null when missing.
     */
    get: (id) => {
      const session = sessions.get(id);
      return session ? { ...session, agentId: session.agent_id } : null;
    },

    /**
     * List sessions for bot messages.
     * @returns All sessions with adapted agent IDs.
     */
    list: () => sessions.list().map((session) => ({ ...session, agentId: session.agent_id })),

    /**
     * List sessions owned by an agent.
     * @param agentId - Owning agent ID.
     * @returns Adapted sessions for the agent.
     */
    listForAgent: (agentId) =>
      sessions.list({ agentId }).map((session) => ({ ...session, agentId: session.agent_id })),

    /**
     * Open an agent's existing standing session.
     * @param agentId - Owning agent ID.
     * @returns The standing session ID after runtime startup.
     * @throws Rejects if agent validation, admission, or runtime startup fails.
     */
    createForAgent: async (agentId) => (await sessions.createForAgent(agentId)).id,

    /**
     * Open a session runtime.
     * @param id - Session ID.
     * @returns Completion of runtime startup.
     * @throws Rejects on missing session, admission failure, or startup failure.
     */
    open: async (id) => {
      await sessions.open(id);
    },

    /**
     * Read a session's peer context without propagating lookup failures.
     * @param id - Session ID.
     * @returns Adapted peer context, or null when unavailable.
     */
    peerContext: (id) => {
      try {
        const context = sessions.peerContext(id);
        return { ...context, agentId: context.agent_id };
      } catch {
        return null;
      }
    },

    ...botTurns(sessions),
  };
}

function botTurns(
  sessions: Sessions,
): Pick<BotSessionsPort, 'submitTurn' | 'activeTurn' | 'turnBySource' | 'retryRejectedTurn'> {
  return {
    /**
     * Enqueue one bot-message turn with its deduplication source.
     * @param id - Target session ID.
     * @param input - Turn input.
     * @param source - Stable source key and kind.
     * @returns The adapted queued turn.
     * @throws BotTurnRejectedError when synchronous enqueue validation fails.
     */
    submitTurn: (id, input, source) => {
      try {
        return { turn: botTurn(sessions.submitTurn(id, source.key, source.kind, input)) };
      } catch (error) {
        // Synchronous enqueue failed before dispatch's microtask could admit execution.
        if (error instanceof Error) throw new BotTurnRejectedError(error.message);
        throw error;
      }
    },

    /**
     * Find the session's first unsettled turn.
     * @param id - Session ID.
     * @returns The active or uncertain turn, or null when none exists.
     */
    activeTurn: (id) => {
      const turn = sessions
        .turns(id)
        .find((turn) => ['dispatching', 'running', 'waiting', 'uncertain'].includes(turn.status));
      return turn ? botTurn(turn) : null;
    },

    /**
     * Find a previously submitted turn by its source key.
     * @param key - Stable deduplication key.
     * @returns The adapted turn, or null when missing.
     */
    turnBySource: (key) => {
      const turn = sessions.bySource(key);
      return turn ? botTurn(turn) : null;
    },

    /**
     * Retry a rejected turn through session validation.
     * @param id - Turn ID.
     * @returns Nothing.
     * @throws If the turn is missing or cannot be retried.
     */
    retryRejectedTurn: (id) => {
      sessions.retryTurn(id);
    },
  };
}

function channelTurn(turn: Turn | null): ChannelTurn | null {
  return turn
    ? {
        id: turn.id,
        status: turn.status,
        started_at: turn.started_at,
        result: turn.result,
        error: turn.error,
      }
    : null;
}

/**
 * Adapt sessions to asynchronous channel operations.
 * @param sessions - Session service that owns runtime and turn validation.
 * @returns Channel session, turn, stop, and deletion operations.
 */
export function channelSessions(sessions: Sessions): ChannelSessions {
  return {
    /**
     * Find the first unsettled turn for a channel session.
     * @param id - Session ID.
     * @returns The active or uncertain turn, or null when none exists.
     */
    activeTurn: async (id) =>
      sessions
        .turns(id)
        .find((turn) => ['dispatching', 'running', 'waiting', 'uncertain'].includes(turn.status)) ??
      null,

    /**
     * Reuse a bot's standing session without starting its runtime.
     * @param input - Session lookup input with a required bot agent ID.
     * @returns The existing standing session ID.
     * @throws Rejects if the bot or its standing session is unavailable.
     */
    create: async (input) => {
      if (input.agent_id === null) throw new Error('A channel requires a bot');
      return (await sessions.createForAgent(input.agent_id, { start: false })).id;
    },

    /**
     * Open a channel session runtime.
     * @param id - Session ID.
     * @returns Completion of runtime startup.
     * @throws Rejects on missing session, admission failure, or startup failure.
     */
    open: async (id) => {
      await sessions.open(id);
    },

    /**
     * Read peer context without propagating lookup failures.
     * @param id - Session ID.
     * @returns Peer context with its session ID, or null when unavailable.
     */
    peerContext: async (id) => {
      try {
        return { ...sessions.peerContext(id), session_id: id };
      } catch {
        return null;
      }
    },

    /**
     * Enqueue a channel turn using its stable source identity.
     * @param id - Target session ID.
     * @param input - Turn input.
     * @param source - Deduplication source key and kind.
     * @returns The channel turn summary.
     * @throws Rejects if enqueue validation or persistence fails.
     */
    submitTurn: async (id, input, source) =>
      channelTurn(sessions.submitTurn(id, source.key, source.kind, input))!,

    /**
     * Find a turn by ID.
     * @param id - Turn ID.
     * @returns A channel turn summary, or null when missing.
     */
    getTurn: async (id) => channelTurn(sessions.getTurn(id)),

    /**
     * Find a turn by its stable source key.
     * @param key - Deduplication key.
     * @returns A channel turn summary, or null when missing.
     */
    turnBySource: async (key) => channelTurn(sessions.bySource(key)),

    /**
     * Stop a session runtime.
     * @param id - Session ID.
     * @returns Completion of session shutdown.
     * @throws Rejects if runtime termination cannot be confirmed.
     */
    stop: sessions.stop,

    /**
     * Reject unsupported session deletion; archive the bot to retain its history.
     * @param id - Session ID.
     * @returns A rejected promise because canonical sessions cannot be deleted.
     * @throws Always rejects; shutdown can fail before deletion is rejected.
     */
    delete: sessions.delete,
  };
}

/**
 * Adapt native settings secrets to the channel credential port.
 * @param settings - Settings service responsible for native storage and validation.
 * @returns Credential availability, lookup, and write operations.
 */
export function channelSecrets(settings: SettingsService): ChannelSecrets {
  return {
    /**
     * Check credential storage availability.
     * @returns Whether the native credential store is available.
     */
    configured: settings.secretsConfigured,

    /**
     * Read a configured channel credential.
     * @param key - Secret key to read.
     * @returns The plaintext value, or null when the key is absent.
     * @throws Rejects if the native credential store is locked or unavailable.
     */
    get: async (key) => {
      if (!settings.listSecrets().some((secret) => secret.key === key)) return null;
      return settings.fetchSecret(key);
    },

    /**
     * Validate and persist a channel credential in the native store.
     * @param key - Secret key to write.
     * @param value - Plaintext credential.
     * @returns Completion of the write.
     * @throws Rejects on invalid input, unavailable storage, or persistence failure.
     */
    put: async (key, value) => {
      settings.putSecret({ key, value });
    },
  };
}
