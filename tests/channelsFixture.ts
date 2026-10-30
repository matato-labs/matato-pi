import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';
import { createChannels } from '../src/channel/index.js';
import type {
  ChannelProvider,
  ChannelSessions,
  ChannelsDependencies,
  ChannelTurn,
  NormalizedEvent,
  Provider,
  SessionContext,
} from '../src/channel/types.js';
import { createChannelsRepository } from '../src/storage/channelsRepository.js';
import { openDatabase } from '../src/storage/database.js';

export function channelsFixture(options: Pick<ChannelsDependencies, 'createMedia'> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'channelsTest'));
  const database = openDatabase(join(root, 'channels.sqlite'));
  const repository = createChannelsRepository(database);
  const secrets = new Map<string, string>();
  const contexts = new Map<string, SessionContext>();
  const turns = new Map<string, ChannelTurn>();
  const sources = new Map<string, ChannelTurn>();
  const create = vi.fn<ChannelSessions['create']>(async (input) => input.id);
  const open = vi.fn<ChannelSessions['open']>(async (id) => {
    contexts.set(id, { session_id: id, agent_id: null, generation: 'generation' });
  });
  const submitTurn = vi.fn<ChannelSessions['submitTurn']>(async (id, input, source) => {
    const existing = sources.get(source.key);
    if (existing) return existing;
    const turn: ChannelTurn = { id: `turn${turns.size + 1}`, status: 'queued' };
    turns.set(turn.id, turn);
    sources.set(source.key, turn);
    return turn;
  });
  const sessions: ChannelSessions = {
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
  const verify = vi.fn<ChannelProvider['verify']>(async () => ({ id: '123' }));
  const send = vi.fn<NonNullable<ChannelProvider['send']>>(async () => ({ state: 'sent', messageKey: '42' }));
  const stopAdapter = vi.fn(async () => {});
  const start = vi.fn<NonNullable<ChannelProvider['start']>>(async () => stopAdapter);
  const answerInteraction = vi.fn<NonNullable<ChannelProvider['answerInteraction']>>(async () => 'answered');
  const ensureConversation = vi.fn<NonNullable<ChannelProvider['ensureConversation']>>(async (request) => ({
    state: 'sent',
    messageKey: request.part.payload.external_message_key as string,
  }));
  const provider: ChannelProvider = { verify, send, start, answerInteraction, ensureConversation };
  const channels = createChannels({
    repository,
    sessions,
    ...options,
    secrets: {
      configured: () => true,
      get: async (key) => secrets.get(key) ?? null,
      put: async (key, value) => {
        secrets.set(key, value);
      },
    },
    providers: { discord: provider, telegram: provider },
  });
  async function online(kind: Provider = 'telegram') {
    secrets.set('channel.token', 'privateCredential');
    const configured = channels.configureConnection({
      provider: kind,
      label: 'Test',
      secret_ref: 'channel.token',
      mode: kind === 'telegram' ? 'polling' : 'gateway',
      enabled: true,
      allowed_sender_ids: ['7', '8'],
    });
    return channels.connect(configured.id);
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
    sessions,
    contexts,
    turns,
    sources,
    create,
    open,
    submitTurn,
    provider,
    verify,
    send,
    start,
    stopAdapter,
    answerInteraction,
    ensureConversation,
    online,
    close,
  };
}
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
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
