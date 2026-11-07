import type { AgentsService } from '../domain/agents/index.js';
import type { BotMessages } from '../domain/botMessages/index.js';
import type { Sessions } from '../domain/sessions/index.js';
import type { Channels } from '../channel/index.js';
import type { createAgentDeletionRepository } from '../storage/agentDeletionRepository.js';

import { DomainError } from '../domain/settings/index.js';

/** Coordinate shutdown before storage removes durable bot data. */
export function createAgentDeletion(services: {
  agents: AgentsService;
  sessions: Sessions;
  botMessages: BotMessages;
  channels: Channels;
  repository: ReturnType<typeof createAgentDeletionRepository>;
}) {
  const deleting = new Set<number>();
  const { agents, sessions, botMessages, channels, repository } = services;

  return async (id: number): Promise<void> => {
    if (deleting.has(id)) throw new Error('Bot deletion is in progress');
    if (!agents.get(id)) {
      if (repository.recover(id) > 0) return;
      throw new DomainError('not_found', 'Agent not found');
    }

    deleting.add(id);

    try {
      await sessions.withAgentDeletion(id, async () => {
        await botMessages.exclusive(async () => {
          for (const turn of repository.affectedTurns(id)) await sessions.cancelTurn(turn.id);

          const owned = channels
            .listConnections()
            .filter((connection) => connection.agent_id === id);

          for (const connection of owned) {
            await channels.disconnect(connection.id);
            channels.configureConnection({ id: connection.id, enabled: false });
          }

          repository.cancelChannelWork(id);
          await channels.flush();

          if (
            owned.some((connection) => {
              const current = channels.listConnections().find((item) => item.id === connection.id);

              return current && (current.enabled || current.state === 'connected');
            })
          )
            throw new Error('Channel changed during bot deletion');

          repository.remove(id);
        });
      });
    } finally {
      deleting.delete(id);
    }
  };
}
