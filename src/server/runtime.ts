import { createSpeechService, type SpeechService } from '../domain/speech/index.ts';
import { createSpeechGateway } from './speechGateway.ts';
import { createAgentDeletion } from './agentDeletion.ts';
import { createBrowserRuntime, withBrowserRuntime } from './browserRuntime.ts';
import { createWebhooksService } from '../domain/webhooks/index.ts';

import { createAgentsService } from '../domain/agents/index.ts';
import { RemoteConnections } from '../domain/desktopConnections/index.ts';
import {
  createSettingsService,
  thinkingLevels,
  type SecretStorePort,
} from '../domain/settings/index.ts';
import { createAutomationsService, createAutomationRuntime } from '../domain/automations/index.ts';
import {
  createSessions,
  type PiPort,
  type PiEvent,
  type Turn,
  type Sessions,
} from '../domain/sessions/index.ts';
import { createBotMessages, type BotMessages } from '../domain/botMessages/index.ts';
import {
  createChannels,
  type Channels,
  type ChannelProvider,
  type Provider,
} from '../channel/index.ts';
import { DiscordProvider } from '../channel/discord/index.ts';
import { TelegramProvider } from '../channel/telegram/index.ts';
import { openDatabase, type AppDatabase } from '../storage/database.ts';
import type { QueryObserver } from '../storage/queryMetrics.ts';
import { createRepositories } from '../storage/repositories.ts';
import { createNativeSecretStore } from '../storage/nativeSecrets.ts';
import { createTranscripts } from '../storage/transcripts.ts';
import { createPi } from '../pi/index.ts';
import {
  botAgents,
  botSessions,
  channelSecrets,
  channelSessions,
  provisionChannelBot,
  sessionAgent,
} from './adapters.ts';
import type { Bridge } from './security.ts';
import type { applicationPaths } from './paths.ts';

export interface RuntimeOptions {
  paths: ReturnType<typeof applicationPaths>;
  bridge: Bridge;
  externalOrigin?: string;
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
  secretStore?: SecretStorePort;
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
 * @param options - Paths, bridge, logging, and optional runtime/provider ports.
 * @returns Domain services, database, scheduler, and ordered worker lifecycle operations.
 * @throws If database setup or service construction fails.
 */
export function createRuntime(options: RuntimeOptions) {
  const database = openDatabase(options.paths.database, { onQuery: options.onQuery });

  try {
    const secretStore =
      options.secretStore ?? createNativeSecretStore({ dataDir: options.paths.data });
    return wireRuntime(options, database, secretStore);
  } catch (error) {
    database.close();
    throw error;
  }
}

function wireRuntime(options: RuntimeOptions, database: AppDatabase, secretStore: SecretStorePort) {
  const { paths, bridge, onError } = options;
  const repositories = createRepositories(database);
  const settings = createSettingsService({ repository: repositories.settings, secretStore });
  const { browser, pi } = runtimeBrowser(options, repositories, settings);
  const agents = createAgentsService({
    repository: repositories.agents,
    onChanged: () => browser.reconcile(),
  });
  let botMessages: BotMessages | undefined;
  let channels: Channels | undefined;
  const channelOutputs = new Set<Promise<void>>();
  const completionListeners = new Set<(turnId: string) => void>();
  const transcripts = createTranscripts({
    sessionRoot: paths.sessions,
    storageRoot: paths.data,
    workingDirectory: paths.workspace,
  });

  const sessions = createSessions({
    repository: repositories.sessions,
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
    onCompleted: (id) => completionListeners.forEach((notify) => notify(id)),
  });
  sessions.subscribeCatalog(() => browser.reconcile());
  const automations = createAutomationsService({
    repository: repositories.automations,
    agents,
    sessions,
  });
  const webhooks = createWebhooksService({ repository: repositories.webhooks, agents, sessions });
  const scheduler = createAutomationRuntime({
    timezone: () => settings.get().timezone,
    load: automations.list,
    run: automations.run,
    onError: (message) => onError(new Error(message)),
  });
  botMessages = createBotMessages({
    repository: repositories.botMessages,
    agents: botAgents(agents),
    sessions: botSessions(sessions),
    onMessageQueued: (message, turn) => reserveBotResult(channels, sessions, message.id, turn.id),
    onWorkerError: onError,
  });

  const providers = options.providers ?? runtimeProviders(repositories.channels, onError);
  const channelService = createChannels({
    repository: repositories.channels,
    sessions: channelSessions(sessions),
    secrets: channelSecrets(settings),
    providers,
    provisionBot: (provider) => provisionChannelBot(agents, provider),
    onError,
  });
  channels = channelService;

  const services = {
    subscribeCompletions(notify: (turnId: string) => void) {
      completionListeners.add(notify);
      return () => {
        completionListeners.delete(notify);
      };
    },
    agents,
    settings,
    automations,
    webhooks,
    sessions,
    botMessages,
    channels: channelService,
    browser,
    speech: createSpeechService({
      getVoice: settings.getVoice,
      fetchSecret: settings.fetchSecret,
      gateway: createSpeechGateway(),
    }),
    browserOrigin: options.externalOrigin ? new URL(options.externalOrigin).origin : undefined,
    bridge,
    deleteAgent: createAgentDeletion({
      agents,
      sessions,
      botMessages,
      channels: channelService,
      repository: repositories.agentDeletion,
    }),
  };

  return {
    ...services,
    database,
    desktopConnections: new RemoteConnections(repositories.desktopConnections),
    scheduler,
    ...runtimeLifecycle(services, { database, scheduler, pi, channelOutputs }),
  };
}

function runtimeBrowser(
  options: RuntimeOptions,
  repositories: ReturnType<typeof createRepositories>,
  settings: ReturnType<typeof createSettingsService>,
) {
  const { paths, bridge } = options;
  const browser = createBrowserRuntime({
    workspaceId: paths.workspace,
    available: (session) => {
      const current = repositories.sessions.get(session.id);
      const agent = repositories.agents.get(session.agent_id);
      return Boolean(
        current &&
        current.agent_id === session.agent_id &&
        !current.archived_at &&
        agent &&
        !agent.archived_at &&
        !agent.deleted_at,
      );
    },
  });
  const rawPi =
    options.pi ??
    createPi({
      workingDirectory: paths.workspace,
      packageRoot: paths.tools,
      memoryDirectory: paths.memory,
      customPackageRoot: paths.customPackage,
      databasePath: paths.database,
      bridge,
      baseUrl: options.baseUrl,
      timezone: () => settings.get().timezone,
    });
  return { browser, pi: withBrowserRuntime(rawPi, browser, options.onError) };
}

function runtimeProviders(
  repository: ReturnType<typeof createRepositories>['channels'],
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
  services: {
    sessions: Sessions;
    botMessages: BotMessages;
    channels: Channels;
    bridge: Bridge;
    speech: SpeechService;
  },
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
      services.speech.close();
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
