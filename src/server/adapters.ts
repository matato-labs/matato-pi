import type { AgentsService } from '../domain/agents/index.js';
import type { SettingsService } from '../domain/settings/index.js';
import { thinkingLevels } from '../domain/settings/index.js';
import type { AgentProfile, Sessions, Turn } from '../domain/sessions/index.js';
import {
  BotTurnRejectedError,
  type BotAgentsPort,
  type BotSessionsPort,
  type BotTurn,
} from '../domain/botMessages/index.js';
import type { ChannelSecrets, ChannelSessions, ChannelTurn } from '../channel/types.js';

export function sessionAgent(agents: AgentsService, id: number): AgentProfile | null {
  const agent = agents.get(id);
  if (!agent) return null;
  return { ...agent, thinking_level: thinkingLevels.find((level) => level === agent.thinking_level) ?? null };
}

export function botAgents(agents: AgentsService): BotAgentsPort {
  return {
    get: (id) => {
      const agent = agents.get(id);
      return agent ? { ...agent, archivedAt: agent.archived_at } : null;
    },
    list: () => agents.list({ includeArchived: true }).map((agent) => ({ ...agent, archivedAt: agent.archived_at })),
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
          ...(turn.response.data?.disposition ? { data: { disposition: turn.response.data.disposition } } : {}),
        }
      : null,
    insertedAt: turn.inserted_at,
    updatedAt: turn.updated_at,
  };
}

export function botSessions(sessions: Sessions): BotSessionsPort {
  return {
    get: (id) => {
      const session = sessions.get(id);
      return session ? { ...session, agentId: session.agent_id } : null;
    },
    list: () => sessions.list().map((session) => ({ ...session, agentId: session.agent_id })),
    listForAgent: (agentId) => sessions.list({ agentId }).map((session) => ({ ...session, agentId: session.agent_id })),
    createForAgent: async (agentId) => (await sessions.createForAgent(agentId)).id,
    open: async (id) => {
      await sessions.open(id);
    },
    peerContext: (id) => {
      try {
        const context = sessions.peerContext(id);
        return { ...context, agentId: context.agent_id };
      } catch {
        return null;
      }
    },
    submitTurn: (id, input, source) => {
      try {
        return { turn: botTurn(sessions.submitTurn(id, source.key, source.kind, input)) };
      } catch (error) {
        // Synchronous enqueue failed before dispatch's microtask could admit execution.
        if (error instanceof Error) throw new BotTurnRejectedError(error.message);
        throw error;
      }
    },
    turnBySource: (key) => {
      const turn = sessions.bySource(key);
      return turn ? botTurn(turn) : null;
    },
    retryRejectedTurn: (id) => {
      sessions.retryTurn(id);
    },
    stop: sessions.stop,
  };
}

function channelTurn(turn: Turn | null): ChannelTurn | null {
  return turn
    ? { id: turn.id, status: turn.status, started_at: turn.started_at, result: turn.result, error: turn.error }
    : null;
}

export function channelSessions(sessions: Sessions): ChannelSessions {
  return {
    create: async (input) => {
      const options = { id: input.id, name: input.name, source: input.source, start: false };
      const session =
        input.agent_id === null
          ? await sessions.createGeneral(options)
          : await sessions.createForAgent(input.agent_id, options);
      return session.id;
    },
    open: async (id) => {
      await sessions.open(id);
    },
    peerContext: async (id) => {
      try {
        return { ...sessions.peerContext(id), session_id: id };
      } catch {
        return null;
      }
    },
    submitTurn: async (id, input, source) => channelTurn(sessions.submitTurn(id, source.key, source.kind, input))!,
    getTurn: async (id) => channelTurn(sessions.getTurn(id)),
    turnBySource: async (key) => channelTurn(sessions.bySource(key)),
    stop: sessions.stop,
    delete: sessions.delete,
  };
}

export function channelSecrets(settings: SettingsService): ChannelSecrets {
  return {
    configured: settings.secretsConfigured,
    get: async (key) => {
      if (!settings.listSecrets().some((secret) => secret.key === key)) return null;
      return settings.fetchSecret(key);
    },
    put: async (key, value) => {
      settings.putSecret({ key, value });
    },
  };
}
