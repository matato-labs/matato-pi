import { createAgentDeletion } from './agentDeletion.js';
import { createAgentDeletionRepository } from '../storage/agentDeletionRepository.js';

import { createAgentsService } from '../domain/agents/index.js';
import { RemoteConnections } from '../domain/desktopConnections/index.js';
import {
  createSettingsService,
  thinkingLevels,
  type EncryptionPort,
} from '../domain/settings/index.js';
import { createAutomationsService, createAutomationRuntime } from '../domain/automations/index.js';
import {
  createSessions,
  type PiPort,
  type PiEvent,
  type Turn,
  type Sessions,
} from '../domain/sessions/index.js';
import { createBotMessages, type BotMessages } from '../domain/botMessages/index.js';
import {
  createChannels,
  type Channels,
  type ChannelProvider,
  type Provider,
} from '../channel/index.js';
import { DiscordProvider } from '../channel/discord/index.js';
import { TelegramProvider } from '../channel/telegram/index.js';
import { createChannelMedia } from '../channel/ingress/mediaBridge.js';
import { openDatabase, type AppDatabase } from '../storage/database.js';
import type { QueryObserver } from '../storage/queryMetrics.js';
import { createAgentsRepository } from '../storage/agentsRepository.js';
import { createSettingsRepository } from '../storage/settingsRepository.js';
import { createDesktopConnectionsRepository } from '../storage/desktopConnectionsRepository.js';
import { createAutomationsRepository } from '../storage/automationsRepository.js';
import { createSessionsRepository } from '../storage/sessionsRepository.js';
import { createBotMessagesRepository } from '../storage/botMessagesRepository.js';
import { createChannelsRepository } from '../storage/channelsRepository.js';
import { createEncryption, decodeEncryptionKey } from '../storage/encryption.js';
import { createTranscripts } from '../storage/transcripts.js';
import { createPi } from '../pi/index.js';
import {
  botAgents,
  botSessions,
  channelSecrets,
  channelSessions,
  provisionChannelBot,
  sessionAgent,
} from './adapters.js';
import type { Bridge } from './security.js';
import type { applicationPaths } from './paths.js';

export interface RuntimeOptions {
  paths: ReturnType<typeof applicationPaths>;
  bridge: Bridge;
  /**
   * Read bridge readiness.
   * @returns The listening URL, or an empty string before startup.
   */
  baseUrl(): string;

  /**
   * Report an asynchronous runtime or worker failure.
   * @param error - Failure to record.
   * @returns Nothing.
   */
  onError(error: Error): void;
  onQuery?: QueryObserver;
  pi?: PiPort;
  providers?: Record<Provider, ChannelProvider>;
  encryptionKey?: string;
}

function notifyBot(
  bots: BotMessages | undefined,
  notification: { sessionId: string; generation: string; event: PiEvent },
  onError: RuntimeOptions['onError'],
) {
  if (!bots) return;
  const { sessionId, generation, event } = notification;
  const update =
    event.type === 'message_end'
      ? { type: 'message_end' as const, message: event.message }
      : {
          type:
            event.type === 'agent_start' || event.type === 'agent_settled'
              ? event.type
              : ('activity' as const),
        };
  void bots.onSessionEvent(sessionId, generation, update).catch(onError);
}

function notifyChannel(
  channels: Channels | undefined,
  turn: Turn,
  pending: Set<Promise<void>>,
  onError: RuntimeOptions['onError'],
) {
  if (!channels) return;
  const work = channels.completeTurn(turn).catch(onError);
  pending.add(work);
  void work.finally(() => pending.delete(work));
}

function reserveBotResult(
  channels: Channels | undefined,
  sessions: Sessions,
  messageId: string,
  turnId: string,
) {
  const source = sessions.getTurn(turnId);
  if (!source) throw new Error('Source turn not found');
  channels?.reserveContinuation(`bot-result:${messageId}`, source);
}

/**
 * Open storage and wire the domain services without starting background workers.
 * @param options - Paths, bridge, logging, encryption, and optional runtime/provider ports.
 * @returns Domain services, database, scheduler, and ordered worker lifecycle operations.
 * @throws If encryption setup, database migration, or service construction fails.
 */
export function createRuntime(options: RuntimeOptions) {
  const key = options.encryptionKey ?? process.env.MATATO_PI_SECRETS_KEY;
  const encryption = createEncryption(key ? decodeEncryptionKey(key) : null);
  const pi =
    options.pi ??
    createPi({
      workingDirectory: options.paths.workspace,
      packageRoot: options.paths.tools,
      memoryDirectory: options.paths.memory,
      customPackageRoot: options.paths.customPackage,
      databasePath: options.paths.database,
      bridge: options.bridge,
      baseUrl: options.baseUrl,
    });
  const database = openDatabase(options.paths.database, { onQuery: options.onQuery });

  try {
    return wireRuntime(options, database, encryption, pi);
  } catch (error) {
    database.close();
    throw error;
  }
}

function wireRuntime(
  options: RuntimeOptions,
  database: AppDatabase,
  encryption: EncryptionPort,
  pi: PiPort,
) {
  const { paths, bridge, onError } = options;
  const settings = createSettingsService({
    repository: createSettingsRepository(database),
    encryption,
  });
  const agents = createAgentsService({ repository: createAgentsRepository(database) });
  let botMessages: BotMessages | undefined;
  let channels: Channels | undefined;
  const channelOutputs = new Set<Promise<void>>();
  const transcripts = createTranscripts({
    sessionRoot: paths.sessions,
    storageRoot: paths.data,
    workingDirectory: paths.workspace,
  });
  const deletionRepository = createAgentDeletionRepository(database);

  const sessions = createSessions({
    repository: createSessionsRepository(database.sqlite),
    transcripts,
    pi,
    getAgent: (id) => sessionAgent(agents, id),
    resolveSettings: (profile) => {
      const resolved = settings.resolve(profile ?? {});
      return {
        model: resolved.model,
        thinkingLevel: thinkingLevels.find((level) => level === resolved.thinking_level) ?? 'off',
      };
    },
    autoStart: false,
    onError,
    onEvent: (sessionId, generation, event) =>
      notifyBot(botMessages, { sessionId, generation, event }, onError),
    onTurn: (turn) => notifyChannel(channels, turn, channelOutputs, onError),
  });
  const automations = createAutomationsService({
    repository: createAutomationsRepository(database),
    agents,
    sessions,
  });
  const scheduler = createAutomationRuntime({
    timezone: () => settings.get().timezone,
    load: automations.list,
    run: automations.run,
    onError: (message) => onError(new Error(message)),
  });
  botMessages = createBotMessages({
    repository: createBotMessagesRepository(database),
    agents: botAgents(agents),
    sessions: botSessions(sessions),
    onMessageQueued: (message, turn) => reserveBotResult(channels, sessions, message.id, turn.id),
    onWorkerError: onError,
  });

  const channelRepository = createChannelsRepository(database);
  const providers = options.providers ?? runtimeProviders(channelRepository, onError);
  const channelService = createChannels({
    repository: channelRepository,
    sessions: channelSessions(sessions),
    secrets: channelSecrets(settings),
    providers,
    provisionBot: (provider) => provisionChannelBot(agents, provider),
    onError,
    createMedia: (ports) => createChannelMedia({ ...ports, root: paths.media }),
  });
  channels = channelService;

  const services = {
    agents,
    settings,
    automations,
    sessions,
    botMessages,
    channels: channelService,
    bridge,
    deleteAgent: createAgentDeletion({
      agents,
      sessions,
      botMessages,
      channels: channelService,
      repository: deletionRepository,
    }),
  };

  return {
    ...services,
    database,
    desktopConnections: new RemoteConnections(createDesktopConnectionsRepository(database)),
    scheduler,
    ...runtimeLifecycle(services, { database, scheduler, pi, channelOutputs }),
  };
}

function runtimeProviders(
  repository: ReturnType<typeof createChannelsRepository>,
  onError: RuntimeOptions['onError'],
): Record<Provider, ChannelProvider> {
  return {
    discord: new DiscordProvider({
      fetch,
      socket: (url) => new WebSocket(url),
      findThread: (connectionId, guildKey, threadKey) =>
        repository
          .listBindings(connectionId)
          .find(
            (binding) =>
              binding.state === 'active' &&
              binding.guild_key === guildKey &&
              binding.thread_key === threadKey,
          ),
      onError: (code) => onError(new Error(code)),
    }),
    telegram: new TelegramProvider({ fetch, onError: (code) => onError(new Error(code)) }),
  };
}

function runtimeLifecycle(
  services: { sessions: Sessions; botMessages: BotMessages; channels: Channels; bridge: Bridge },
  resources: {
    database: AppDatabase;
    scheduler: ReturnType<typeof createAutomationRuntime>;
    pi: PiPort;
    channelOutputs: Set<Promise<void>>;
  },
) {
  const { sessions, botMessages, channels, bridge } = services;
  const { database, scheduler, pi, channelOutputs } = resources;
  let closed = false;

  return {
    /**
     * Start session recovery, bot messages, channel providers, and the scheduler in order.
     * @param signal - Startup cancellation signal, checked between worker starts.
     * @returns Completion of worker startup.
     * @throws Rejects on cancellation or worker startup failure.
     */
    async start(signal: AbortSignal) {
      signal.throwIfAborted();
      sessions.start();
      await botMessages.start();
      signal.throwIfAborted();
      await channels.start();
      signal.throwIfAborted();
      await scheduler.start();
    },

    /**
     * Stop workers and ingress before releasing bridge credentials and database storage.
     * @param ingressClosed - Completion of all admitted HTTP handlers.
     * @returns Completion of cleanup; successful repeated calls do nothing.
     * @throws Rejects if any worker or ingress fails to stop, retaining database ownership.
     */
    async close(ingressClosed: Promise<void>) {
      if (closed) return;
      scheduler.stop();
      const sessionsClosed = sessions.close();
      const workers = await Promise.allSettled([
        sessionsClosed,
        pi.close(),
        channels.stop(),
        botMessages.stop(),
        ingressClosed,
      ]);
      await sessionsClosed;

      if (workers.some((result) => result.status === 'rejected'))
        throw new Error('A background worker did not stop cleanly');
      await Promise.all(channelOutputs);
      bridge.clear();
      database.close();
      closed = true;
    },
  };
}
