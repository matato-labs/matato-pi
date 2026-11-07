import { expect, onTestFinished, vi } from 'vitest';

import { createChannels } from '../src/channel/index.ts';
import type { ChannelProvider } from '../src/channel/providerTypes.ts';

import type { Connection } from '../src/channel/connectionTypes.ts';

import type { Delivery } from '../src/channel/delivery/records.ts';
import { channelSecrets, channelSessions } from '../src/server/adapters.ts';
import { createAgentDeletion } from '../src/server/agentDeletion.ts';
import { botMessages } from '../src/storage/schema.ts';
import { apiFixture } from './apiFixture.ts';
import { part } from './channelsDeliveryFixtures.ts';

export function gate<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

export async function deletionChannelFixture() {
  const f = await apiFixture();
  const send = vi.fn<NonNullable<ChannelProvider['send']>>(async () => ({
    state: 'sent',
    messageKey: 'sent',
  }));
  const ensureConversation = vi.fn<NonNullable<ChannelProvider['ensureConversation']>>(
    async (request) => ({
      state: 'sent',
      messageKey: request.part.payload.external_message_key as string,
    }),
  );
  const sessionPorts = channelSessions(f.services.sessions);
  const secretPorts = channelSecrets(f.services.settings);
  const channels = createChannels({
    repository: f.channelRepository,
    sessions: sessionPorts,
    secrets: secretPorts,
    provisionBot: (provider) => f.services.agents.create({ name: provider }).id,
    providers: {
      discord: { verify: async () => ({ id: 'discord' }), send, ensureConversation },
      telegram: { verify: async () => ({ id: 'telegram' }), send, ensureConversation },
    },
  });
  const deleteAgent = createAgentDeletion({
    ...f.services,
    channels,
    repository: f.deletionRepository,
  });

  f.services.channels = channels;
  f.services.deleteAgent = deleteAgent;
  onTestFinished(() => channels.stop());

  function delivery(connection: Connection, changes: Partial<Delivery> = {}) {
    const destination = changes.destination ?? {
      channel_key: 'keep',
      guild_key: '',
      thread_key: '',
    };

    if (!changes.binding_id)
      f.channelRepository.insertBinding({
        connection_id: connection.id,
        channel_key: destination.channel_key as string,
        guild_key: destination.guild_key as string,
        thread_key: destination.thread_key as string,
        scope_key: 'sender',
        session_id: null,
        state: 'active',
        epoch: 1,
      });

    return f.channelRepository.insertDelivery({
      connection_id: connection.id,
      binding_id: null,
      source_key: 'explicit:keep',
      purpose: 'explicit',
      connection_epoch: connection.epoch,
      binding_epoch: null,
      destination: { channel_key: 'keep', guild_key: '', thread_key: '' },
      state: 'pending',
      operation: 'send',
      error: null,
      parts: [part()],
      current_part: 0,
      ...changes,
    });
  }

  return {
    ...f,
    channels,
    deleteAgent,
    send,
    ensureConversation,
    sessionPorts,
    secretPorts,
    delivery,
  };
}

export async function relatedOutputFixture(
  scope: 'connection' | 'binding' | 'turn' | 'bot-result',
) {
  const f = await deletionChannelFixture();
  const keep = await f.channels.saveIntegration('discord', 'keep-secret', ['sender']);
  const owned =
    scope === 'connection'
      ? await f.channels.saveIntegration('telegram', 'owned-secret', ['sender'])
      : null;
  const owner = owned
    ? f.services.agents.get(owned.agent_id!)!
    : f.services.agents.create({ name: 'Delete' });
  const source = await f.services.sessions.createForAgent(owner.id);
  const peer = f.services.agents.create({ name: 'Peer' });
  const target = await f.services.sessions.createForAgent(peer.id);
  const stamp = { inserted_at: new Date().toISOString(), updated_at: new Date().toISOString() };

  f.database.db
    .insert(botMessages)
    .values({
      id: 'request',
      source_session_id: source.id,
      recipient_id: peer.id,
      session_id: target.id,
      generation: 'g',
      message: 'Run',
      status: 'completed',
      ...stamp,
    })
    .run();
  const turn = f.services.sessions.submitTurn(target.id, 'bot-message:request', 'bot-message', {
    message: 'Run',
  });

  await expect.poll(() => f.services.sessions.getTurn(turn.id)?.status).toBe('waiting');
  const binding =
    scope !== 'connection'
      ? f.channelRepository.insertBinding({
          connection_id: keep.id,
          channel_key: 'related',
          guild_key: '',
          thread_key: '',
          scope_key: 'sender',
          session_id: scope === 'binding' ? source.id : target.id,
          state: 'active',
          epoch: 1,
        })
      : null;
  const related = f.delivery(owned ?? keep, {
    source_key:
      scope === 'turn'
        ? `turn:${turn.id}`
        : scope === 'bot-result'
          ? 'bot-result:request'
          : 'explicit:related',
    purpose: binding ? 'reply' : 'explicit',
    binding_id: binding?.id ?? null,
    binding_epoch: binding?.epoch ?? null,
    destination: { channel_key: 'related', guild_key: '', thread_key: '' },
  });
  const survivor = f.delivery(keep);

  return { ...f, owner, source, related, survivor };
}
