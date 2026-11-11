import { join } from 'node:path';
import { mkdirSync } from 'node:fs';

import { createAgentDeletion } from '../src/server/agentDeletion.ts';
import { createSubscriptionsService } from '../src/domain/subscriptions/index.ts';
import { createRepositories } from '../src/storage/repositories.ts';
import { createScriptArtifacts, createSubscriptionRunner } from '../src/subscriptions/index.ts';

import Fastify from 'fastify';
import { onTestFinished } from 'vitest';

import { createAgentsService, type AgentsService } from '../src/domain/agents/index.ts';
import { createSettingsService } from '../src/domain/settings/index.ts';
import type { PiPort } from '../src/domain/sessions/types.ts';
import { createAutomationsService } from '../src/domain/automations/index.ts';
import { createBotMessages } from '../src/domain/botMessages/index.ts';
import { createChannels } from '../src/channel/index.ts';
import { createSecretStoreFixture } from './secretStoreFixture.ts';
import {
  botAgents,
  botSessions,
  channelSecrets,
  channelSessions,
  sessionAgent,
  subscriptionSessions,
} from '../src/server/adapters.ts';
import { createBridge } from '../src/server/security.ts';
import { registerApi, type ApiServices } from '../src/server/api/index.ts';
import { createOperations } from '../src/server/operations.ts';
import { sessionFixture } from './sessionsFixture.ts';

/**
 * Starts the API with isolated storage and mock Pi transport.
 * @returns The ready Fastify app and services with automatic test cleanup.
 */
export async function apiFixture(options: { autoStart?: boolean } = {}) {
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
  const fixture = sessionFixture({ getAgent: (id) => sessionAgent(agents, id), pi, ...options });
  const { database, sessions } = fixture;

  const repositories = createRepositories(database);

  agents = createAgentsService({ repository: repositories.agents });

  const settings = createSettingsService({
    repository: repositories.settings,
    secretStore: createSecretStoreFixture(),
  });
  const automations = createAutomationsService({
    repository: repositories.automations,
    agents,
    sessions,
  });
  const botMessages = createBotMessages({
    repository: repositories.botMessages,
    agents: botAgents(agents),
    sessions: botSessions(sessions),
  });
  const channelRepository = repositories.channels;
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
  const deletionRepository = repositories.agentDeletion;

  mkdirSync(join(fixture.root, 'workspace'), { recursive: true });
  const subscriptions = createSubscriptionsService({
    repository: repositories.subscriptions,
    agents,
    sessions: subscriptionSessions(sessions),
    artifacts: createScriptArtifacts(
      join(fixture.root, 'workspace'),
      join(fixture.root, 'subscriptionArtifacts'),
    ),
    runner: createSubscriptionRunner(),
  });
  const operations = createOperations(fixture.root, '');
  const services: ApiServices = {
    agents,
    settings,
    automations,
    subscriptions,
    sessions,
    botMessages,
    channels,
    deleteAgent: createAgentDeletion({
      subscriptions,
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
  const app = Fastify({ routerOptions: { maxParamLength: 16_384 } });

  await registerApi(app, services);
  await app.ready();
  onTestFinished(async () => {
    await app.close();
    await subscriptions.close();
    await channels.stop();
    await botMessages.stop();
    await operations.close();
    await fixture.close();
  });

  return { ...fixture, app, services, channelRepository, deletionRepository, operations };
}
