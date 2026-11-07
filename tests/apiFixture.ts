import { createAgentDeletion } from '../src/server/agentDeletion.js';
import { createAgentDeletionRepository } from '../src/storage/agentDeletionRepository.js';

import { join } from 'node:path';

import Fastify from 'fastify';
import { onTestFinished } from 'vitest';

import { createAgentsService, type AgentsService } from '../src/domain/agents/index.js';
import { createSettingsService } from '../src/domain/settings/index.js';
import type { PiPort } from '../src/domain/sessions/index.js';
import { createAutomationsService } from '../src/domain/automations/index.js';
import { createBotMessages } from '../src/domain/botMessages/index.js';
import { createChannels } from '../src/channel/index.js';
import { createMediaStore } from '../src/channel/ingress/mediaStore.js';
import { createAgentsRepository } from '../src/storage/agentsRepository.js';
import { createSettingsRepository } from '../src/storage/settingsRepository.js';
import { createAutomationsRepository } from '../src/storage/automationsRepository.js';
import { createBotMessagesRepository } from '../src/storage/botMessagesRepository.js';
import { createChannelsRepository } from '../src/storage/channelsRepository.js';
import { createEncryption } from '../src/storage/encryption.js';
import {
  botAgents,
  botSessions,
  channelSecrets,
  channelSessions,
  sessionAgent,
} from '../src/server/adapters.js';
import { createBridge } from '../src/server/security.js';
import { registerApi, type ApiServices } from '../src/server/api/index.js';
import { createOperations } from '../src/server/operations.js';
import { sessionFixture } from './sessionsFixture.js';

/**
 * Starts the API with isolated storage and mock Pi transport.
 * @returns The ready Fastify app and services with automatic test cleanup.
 */
export async function apiFixture() {
  let agents: AgentsService;
  const pi: PiPort = {
    close: async () => {},
    start: () => ({
      request: async () => ({
        type: 'response',
        success: true,
        data: { models: [{ provider: 'fixture', id: 'test' }] },
      }),
      respond: async () => {},
      stop: async () => {},
      setGeneration: () => {},
    }),
    discoverModels: async () => [{ provider: 'fixture', id: 'test' }],
  };
  const fixture = sessionFixture({ getAgent: (id) => sessionAgent(agents, id), pi });
  const { database, sessions } = fixture;

  agents = createAgentsService({ repository: createAgentsRepository(database) });

  const settings = createSettingsService({
    repository: createSettingsRepository(database),
    encryption: createEncryption(Buffer.alloc(32, 7)),
  });
  const automations = createAutomationsService({
    repository: createAutomationsRepository(database),
    agents,
    sessions,
  });
  const botMessages = createBotMessages({
    repository: createBotMessagesRepository(database),
    agents: botAgents(agents),
    sessions: botSessions(sessions),
  });
  const channelRepository = createChannelsRepository(database);
  const channels = createChannels({
    repository: channelRepository,
    sessions: channelSessions(sessions),
    secrets: channelSecrets(settings),
    provisionBot: (provider) => agents.create({ name: `${provider} bot` }).id,
    providers: {
      telegram: { verify: async () => ({ id: 'telegramBot' }) },
      discord: { verify: async () => ({ id: 'discordBot' }) },
    },
  });
  const deletionRepository = createAgentDeletionRepository(database, fixture.transcripts, {
    root: join(fixture.root, 'media'),
    ...createMediaStore(join(fixture.root, 'media')),
  });

  deletionRepository.recover();

  const operations = createOperations(fixture.root, '');
  const services: ApiServices = {
    agents,
    settings,
    automations,
    sessions,
    botMessages,
    channels,
    deleteAgent: createAgentDeletion({
      agents,
      sessions,
      botMessages,
      channels,
      repository: deletionRepository,
    }),
    bridge: createBridge(),
    diagnostics: {
      reportError: operations.reportError,
      snapshot: () => ({
        status: 'ok',
        ...operations.snapshot(),
        sessions: { active: 0, total: sessions.list().length },
        workers: [],
      }),
    },
  };
  const app = Fastify();

  await registerApi(app, services);
  await app.ready();
  onTestFinished(async () => {
    await app.close();
    await channels.stop();
    await botMessages.stop();
    await operations.close();
    await fixture.close();
  });

  return { ...fixture, app, services, channelRepository, deletionRepository, operations };
}
