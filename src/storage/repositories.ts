import type { AppDatabase } from './database.ts';
import { createAgentDeletionRepository } from './agentDeletionRepository.ts';
import { createAgentsRepository } from './agentsRepository.ts';
import { createAutomationsRepository } from './automationsRepository.ts';
import { createBotMessagesRepository } from './botMessagesRepository.ts';
import { createChannelsRepository } from './channelsRepository.ts';
import { createDesktopConnectionsRepository } from './desktopConnectionsRepository.ts';
import { createSessionsRepository } from './sessionsRepository.ts';
import { createSettingsRepository } from './settingsRepository.ts';
import { createSubscriptionsRepository } from './subscriptionsRepository.ts';

/**
 * Constructs repositories sharing one caller-owned database connection.
 * @param database - Open, migrated database; the caller retains lifecycle ownership.
 * @returns Storage adapters for the application services.
 */
export function createRepositories(database: AppDatabase) {
  return {
    agentDeletion: createAgentDeletionRepository(database),
    agents: createAgentsRepository(database),
    automations: createAutomationsRepository(database),
    botMessages: createBotMessagesRepository(database),
    channels: createChannelsRepository(database),
    desktopConnections: createDesktopConnectionsRepository(database),
    sessions: createSessionsRepository(database.sqlite),
    settings: createSettingsRepository(database),
    subscriptions: createSubscriptionsRepository(database),
  };
}
