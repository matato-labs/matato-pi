import { existsSync } from 'node:fs';

import { expect, test, vi } from 'vitest';

import { deletionChannelFixture, gate } from './agentDeletionChannelFixtures.js';
import { channelEvent } from './channelsFixture.js';
import { part } from './channelsDeliveryFixtures.js';

test('deletion waits for a related thread transport even after abort releases its worker', async () => {
  const f = await deletionChannelFixture();
  const entered = gate();
  const release = gate();
  let aborted = false;

  f.ensureConversation.mockImplementation(async ({ signal }) => {
    signal.addEventListener('abort', () => {
      aborted = true;
    });
    entered.resolve();
    await release.promise;

    return { state: 'sent', messageKey: 'thread' };
  });
  const connection = await f.channels.saveIntegration('discord', 'secret', ['sender']);
  const owner = f.services.agents.create({ name: 'Delete bound session' });
  const session = await f.services.sessions.createForAgent(owner.id);
  const binding = f.channelRepository.insertBinding({
    connection_id: connection.id,
    channel_key: 'related',
    guild_key: 'guild',
    thread_key: 'thread',
    scope_key: 'sender',
    session_id: session.id,
    state: 'active',
    epoch: 1,
  });
  const delivery = f.delivery(connection, {
    binding_id: binding.id,
    binding_epoch: binding.epoch,
    purpose: 'conversation',
    source_key: 'conversation:related',
    parts: [part({ payload: { external_message_key: 'thread' } })],
  });
  const working = f.channels.tick();

  await entered.promise;
  let completed = false;
  const deleting = f.deleteAgent(owner.id).then(() => {
    completed = true;
  });

  try {
    await expect.poll(() => aborted).toBe(true);
    // The worker has recorded cancellation, but the transport still executes.
    await working;
    expect(completed).toBe(false);
    expect(f.channelRepository.getDelivery(delivery.id)).toBeDefined();
    expect(existsSync(session.session_file!)).toBe(true);
    release.resolve();
    await deleting;
    expect(f.channelRepository.getDelivery(delivery.id)).toBeUndefined();
    expect(f.channels.status(connection.id)?.state).toBe('connected');
  } finally {
    release.resolve();
    await Promise.all([working, deleting]);
  }
});

test('deletion drains thread authorization before removal and prevents a late transport launch', async () => {
  const f = await deletionChannelFixture();
  const entered = gate();
  const release = gate();
  const connection = await f.channels.saveIntegration('discord', 'secret', ['sender']);
  const binding = f.channelRepository.insertBinding({
    connection_id: connection.id,
    channel_key: 'room',
    guild_key: '',
    thread_key: '',
    scope_key: 'sender',
    session_id: null,
    state: 'active',
    epoch: 1,
  });
  const delivery = f.delivery(connection, {
    binding_id: binding.id,
    binding_epoch: binding.epoch,
    purpose: 'conversation',
    source_key: 'conversation:related',
    parts: [part({ payload: { external_message_key: 'thread' } })],
  });
  const get = f.secretPorts.get;

  vi.spyOn(f.secretPorts, 'get')
    .mockImplementationOnce(get)
    .mockImplementationOnce(async (key) => {
      entered.resolve();
      await release.promise;

      return get(key);
    });
  const working = f.channels.tick();

  await entered.promise;
  let completed = false;
  const deleting = f.deleteAgent(connection.agent_id!).then(() => {
    completed = true;
  });

  try {
    await expect.poll(() => f.channelRepository.getDelivery(delivery.id)?.state).toBe('cancelled');
    expect(completed).toBe(false);
    expect(f.services.agents.get(connection.agent_id!)).not.toBeNull();
    release.resolve();
    await Promise.all([working, deleting]);
    expect(f.ensureConversation).not.toHaveBeenCalled();
    expect(f.channelRepository.getDelivery(delivery.id)).toBeUndefined();
    expect(f.services.agents.get(connection.agent_id!)).toBeNull();
  } finally {
    release.resolve();
    await Promise.all([working, deleting]);
  }
});

test('deletion drains an interrupted related admission call and fences new events on its old binding', async () => {
  const f = await deletionChannelFixture();
  const entered = gate();
  const release = gate();
  const connection = await f.channels.saveIntegration('discord', 'secret', ['sender']);
  const owner = f.services.agents.create({ name: 'Delete bound session' });
  const session = await f.services.sessions.createForAgent(owner.id);
  const binding = f.channelRepository.insertBinding({
    connection_id: connection.id,
    channel_key: 'room',
    guild_key: '',
    thread_key: '',
    scope_key: 'sender',
    session_id: session.id,
    state: 'active',
    epoch: 1,
  });

  vi.spyOn(f.sessionPorts, 'open').mockImplementation(async () => {
    entered.resolve();
    await release.promise;
  });
  const submit = vi.spyOn(f.sessionPorts, 'submitTurn');
  const event = await f.channels.receiveEvent(
    connection.id,
    connection.epoch,
    channelEvent('related', {
      actor_key: 'sender',
      channel_key: 'room',
    }),
  );
  const working = f.channels.tick();

  await entered.promise;
  let completed = false;
  const deleting = f.deleteAgent(owner.id).then(() => {
    completed = true;
  });

  try {
    await expect.poll(() => f.channelRepository.getEvent(event.id)?.state).toBe('cancelled');
    expect(completed).toBe(false);
    expect(f.channelRepository.getBinding(binding.id)?.state).toBe('retired');
    expect(existsSync(session.session_file!)).toBe(true);
    const next = await f.channels.receiveEvent(
      connection.id,
      connection.epoch,
      channelEvent('next', {
        actor_key: 'sender',
        channel_key: 'room',
      }),
    );

    expect(next.binding_id).not.toBe(binding.id);
    expect(f.channelRepository.getBinding(next.binding_id!)?.session_id).toBeNull();
    release.resolve();
    await deleting;
    expect(submit).not.toHaveBeenCalled();
    expect(f.services.agents.get(owner.id)).toBeNull();
    expect(f.channelRepository.getEvent(event.id)).toBeUndefined();
    expect(f.channelRepository.getEvent(next.id)).toBeDefined();
  } finally {
    release.resolve();
    await Promise.all([working, deleting]);
  }
});
