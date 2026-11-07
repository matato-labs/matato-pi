import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { vi } from 'vitest';

import { createChannels } from '../src/channel/index.ts';
import type { ChannelProvider } from '../src/channel/providerTypes.ts';

import type {
  ChannelSessions,
  ChannelsDependencies,
  ChannelTurn,
  ChannelSourceTurn,
  SessionContext,
} from '../src/channel/types.ts';

import type { NormalizedEvent } from '../src/channel/eventTypes.ts';

import type { Provider } from '../src/channel/connectionTypes.ts';
import { createAgentsRepository } from '../src/storage/agentsRepository.ts';
import { createChannelsRepository } from '../src/storage/channelsRepository.ts';
import { openDatabase } from '../src/storage/database.ts';

function sessionFixture() {
  const contexts = new Map<string, SessionContext>();
  const turns = new Map<string, ChannelTurn>();
  const sources = new Map<string, ChannelTurn>();
  const sessionAgents = new Map<string, number | null>();
  const activeTurns = new Map<string, ChannelSourceTurn>();
  const create = vi.fn<ChannelSessions['create']>(async (input) => {
    const id = input.agent_id === null ? input.id : `bot${input.agent_id}`;

    sessionAgents.set(id, input.agent_id);

    return id;
  });
  const open = vi.fn<ChannelSessions['open']>(async (id) => {
    contexts.set(id, {
      session_id: id,
      agent_id: sessionAgents.get(id) ?? null,
      generation: 'generation',
    });
  });
  const submitTurn = vi.fn<ChannelSessions['submitTurn']>(async (id, input, source) => {
    const existing = sources.get(source.key);

    if (existing) return existing;

    const turn: ChannelTurn = { id: `turn${turns.size + 1}`, status: 'queued' };

    turns.set(turn.id, turn);
    sources.set(source.key, turn);
    activeTurns.set(id, { id: turn.id, source_kind: source.kind, source_key: source.key });

    return turn;
  });
  const sessions: ChannelSessions = {
    activeTurn: async (id) => activeTurns.get(id) ?? null,
    create,
    open,
    submitTurn,
    peerContext: async (id) => contexts.get(id) ?? null,
    getTurn: async (id) => turns.get(id) ?? null,
    turnBySource: async (key) => sources.get(key) ?? null,
    stop: async (id) => {
      contexts.delete(id);
    },
    delete: async (id) => {
      contexts.delete(id);
    },
  };

  return { sessions, contexts, activeTurns, turns, sources, create, open, submitTurn };
}

function providerFixture() {
  const verify = vi.fn<ChannelProvider['verify']>(async () => ({ id: '123' }));
  const send = vi.fn<NonNullable<ChannelProvider['send']>>(async () => ({
    state: 'sent',
    messageKey: '42',
  }));
  const stopAdapter = vi.fn(async () => {});
  const start = vi.fn<NonNullable<ChannelProvider['start']>>(async () => stopAdapter);
  const answerInteraction = vi.fn<NonNullable<ChannelProvider['answerInteraction']>>(
    async () => 'answered',
  );
  const ensureConversation = vi.fn<NonNullable<ChannelProvider['ensureConversation']>>(
    async (request) => ({
      state: 'sent',
      messageKey: request.part.payload.external_message_key as string,
    }),
  );
  const provider: ChannelProvider = { verify, send, start, answerInteraction, ensureConversation };

  return { provider, verify, send, start, stopAdapter, answerInteraction, ensureConversation };
}

/**
 * Creates persistent channel state with mock sessions and providers.
 * @param options - Media and bot provisioning overrides.
 * @returns The channel service, test controls, and explicit cleanup.
 */
export function channelsFixture(
  options: Pick<ChannelsDependencies, 'createMedia' | 'provisionBot'> = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'channelsTest'));
  const database = openDatabase(join(root, 'channels.sqlite'));
  const repository = createChannelsRepository(database);
  const secrets = new Map<string, string>();
  const session = sessionFixture();
  const adapter = providerFixture();
  const provisionBot = vi.fn(
    (kind: Provider) =>
      createAgentsRepository(database).create({
        name: `${kind} ${repository.listConnections().length + 1}`,
        avatar_ref: null,
        instructions: '',
        model: null,
        thinking_level: null,
        bot_group_id: null,
        is_main: false,
      }).id,
  );
  const channels = createChannels({
    repository,
    sessions: session.sessions,
    provisionBot,
    ...options,
    secrets: {
      configured: () => true,
      get: async (key) => secrets.get(key) ?? null,
      put: async (key, value) => {
        secrets.set(key, value);
      },
    },
    providers: { discord: adapter.provider, telegram: adapter.provider },
  });

  async function online(kind: Provider = 'telegram') {
    secrets.set('channel.token', 'privateCredential');

    const configured = channels.configureConnection({
      provider: kind,
      label: 'Test',
      secret_ref: 'channel.token',
      mode: kind === 'telegram' ? 'polling' : 'gateway',
      enabled: true,
      agent_id: provisionBot(kind),
      allowed_sender_ids: ['7', '8'],
    });

    return channels.connect(configured.id);
  }

  // Seed a past ingress route without opening Pi or leaving a pending turn.
  async function sourceRoute(
    connection: import('../src/channel/connectionTypes.ts').Connection,
    channel: string,
  ) {
    const event = await channels.receiveEvent(
      connection.id,
      connection.epoch,
      channelEvent(`route:${connection.epoch}:${channel}`, { channel_key: channel }),
    );
    const sessionId = await session.sessions.create({
      id: `bot${connection.agent_id}`,
      name: connection.label,
      agent_id: connection.agent_id,
      source: 'channel',
    });

    repository.updateEvent(event.id, { state: 'completed' });
    return repository.updateBinding(event.binding_id!, { session_id: sessionId });
  }

  async function close() {
    await channels.stop();
    database.close();
    rmSync(root, { recursive: true, force: true });
  }

  return {
    root,
    database,
    repository,
    channels,
    secrets,
    ...session,
    provisionBot,
    ...adapter,
    online,
    sourceRoute,
    close,
  };
}

/**
 * Builds a normalized message event.
 * @param key - Event and external message identity.
 * @param patch - Fields that replace the defaults.
 * @returns The normalized event.
 */
export function channelEvent(key = 'one', patch: Partial<NormalizedEvent> = {}): NormalizedEvent {
  return {
    event_key: key,
    kind: 'message',
    actor_key: '7',
    channel_key: '-9',
    guild_key: '',
    thread_key: '',
    external_message_key: key,
    text: 'Hello',
    metadata: {},
    ...patch,
  };
}

/**
 * Creates a promise that the test resolves explicitly.
 * @returns The promise and its resolver.
 */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}
