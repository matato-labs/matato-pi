import type { AgentsService } from '../domain/agents/index.ts';
import type { BotMessages } from '../domain/botMessages/index.ts';
import type { Sessions } from '../domain/sessions/index.ts';
import type { Channels } from '../channel/index.ts';
import type { createAgentDeletionRepository } from '../storage/agentDeletionRepository.ts';

import { DomainError } from '../domain/settings/index.ts';

/** Coordinate shutdown before storage hides the bot without removing data. */
export function createAgentDeletion(services: {
  agents: AgentsService;
  sessions: Sessions;
  botMessages: BotMessages;
  channels: Channels;
  repository: ReturnType<typeof createAgentDeletionRepository>;
  subscriptions?: { stopOwner(id: number): Promise<void> };
}) {
  const deleting = new Set<number>();
  const { agents, sessions, botMessages, channels, repository } = services;

  return async (id: number): Promise<void> => {
    if (deleting.has(id)) throw new Error('Bot deletion is in progress');
    if (!agents.get(id)) throw new DomainError('not_found', 'Agent not found');

    deleting.add(id);

    try {
      await services.subscriptions?.stopOwner(id);
      const scope = repository.cancelChannelWork(id);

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

          await channels.drainCancelled(scope);

          if (
            owned.some((connection) => {
              const current = channels.listConnections().find((item) => item.id === connection.id);

              return current && (current.enabled || current.state === 'connected');
            })
          )
            throw new Error('Channel changed during bot deletion');

          repository.tombstone(id);
        });
      });
    } finally {
      deleting.delete(id);
    }
  };
}
