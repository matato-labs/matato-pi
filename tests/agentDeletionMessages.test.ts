import { existsSync } from 'node:fs';

import { expect, test, vi } from 'vitest';

import { botMessages, channelDeliveries } from '../src/storage/schema.ts';
import { apiFixture } from './apiFixture.ts';

async function fixture() {
  const fixture = await apiFixture();
  const { services, database, pi } = fixture;
  const stops = new Set<number>();
  const start = pi.start.bind(pi);

  vi.spyOn(pi, 'start').mockImplementation((options) => {
    const runtime = start(options);

    return {
      ...runtime,
      stop: async () => {
        stops.add(options.session.agent_id);
        await runtime.stop();
      },
    };
  });
  const owner = services.agents.create({ name: 'Delete requester' });
  const recipient = services.agents.create({ name: 'Retain recipient' });
  const child = services.agents.create({ name: 'Retain child recipient' });
  const source = await services.sessions.createForAgent(owner.id);
  const target = await services.sessions.createForAgent(recipient.id);
  const childSession = await services.sessions.createForAgent(child.id);
  const stamp = { inserted_at: new Date().toISOString(), updated_at: new Date().toISOString() };

  database.db
    .insert(botMessages)
    .values([
      {
        id: 'request',
        source_session_id: source.id,
        recipient_id: recipient.id,
        session_id: target.id,
        generation: 'g',
        message: 'Run',
        status: 'running',
        ...stamp,
      },
      {
        id: 'child-request',
        parent_id: 'request',
        source_session_id: target.id,
        recipient_id: child.id,
        session_id: childSession.id,
        generation: 'g',
        message: 'Child run',
        status: 'running',
        ...stamp,
      },
    ])
    .run();
  const turn = services.sessions.submitTurn(target.id, 'bot-message:request', 'bot-message', {
    message: 'Run',
  });
  const childTurn = services.sessions.submitTurn(
    childSession.id,
    'bot-message:child-request',
    'bot-message',
    { message: 'Child run' },
  );

  await expect.poll(() => services.sessions.getTurn(turn.id)?.status).toBe('waiting');
  await expect.poll(() => services.sessions.getTurn(childTurn.id)?.status).toBe('waiting');

  const resultTurn = services.sessions.submitTurn(target.id, 'bot-result:request', 'bot-result', {
    message: 'Result',
  });
  const connection = await services.channels.saveIntegration('discord', 'secret', ['sender']);

  database.db
    .insert(channelDeliveries)
    .values(
      [`turn:${childTurn.id}`, 'bot-result:request', 'message:unrelated:keep'].map((key) => ({
        connection_id: connection.id,
        source_key: key,
        purpose: 'reply',
        connection_epoch: connection.epoch,
        destination: '{}',
        state: 'sent',
        ...stamp,
      })),
    )
    .run();

  return {
    ...fixture,
    owner,
    recipient,
    child,
    source,
    target,
    childSession,
    stops,
    turn,
    childTurn,
    resultTurn,
  };
}

test('deletion cancels running message descendants and queued results without removing peer conversations', async () => {
  const {
    services,
    database,
    owner,
    recipient,
    child,
    source,
    target,
    childSession,
    stops,
    turn,
    childTurn,
    resultTurn,
  } = await fixture();

  await services.deleteAgent(owner.id);
  await services.botMessages.tick();

  expect(stops).toEqual(new Set([owner.id, recipient.id, child.id]));
  expect(services.sessions.get(source.id)).toBeNull();
  expect(database.sqlite.prepare('SELECT * FROM bot_messages').all()).toHaveLength(2);
  expect(database.sqlite.prepare('SELECT source_key FROM channel_deliveries').all()).toHaveLength(
    3,
  );
  expect(services.channels.listConnections()).toHaveLength(1);
  for (const cancelled of [turn, childTurn, resultTurn]) {
    expect(services.sessions.getTurn(cancelled.id)).toBeNull();
    expect(services.sessions.bySource(cancelled.source_key)).toBeNull();
    expect(
      database.sqlite.prepare('SELECT status FROM session_turns WHERE id=?').get(cancelled.id),
    ).toEqual({ status: 'cancelled' });
  }
  expect(services.sessions.turns(target.id)).toEqual([]);
  expect(services.sessions.turns(childSession.id)).toEqual([]);
  for (const kept of [target, childSession]) {
    expect(services.sessions.get(kept.id)).not.toBeNull();
    expect(existsSync(kept.session_file!)).toBe(true);
    expect(services.agents.get(kept.agent_id)).not.toBeNull();
  }
});

test('message serialization drains work before deletion and fences late queued results', async () => {
  const { services, database, owner } = await fixture();
  let release = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const worker = services.botMessages.exclusive(() => blocked);
  const deleting = services.deleteAgent(owner.id);

  await expect
    .poll(() => {
      try {
        services.sessions.peerContext(
          services.sessions.list().find((session) => session.agent_id === owner.id)!.id,
        );
      } catch {
        return true;
      }
      return false;
    })
    .toBe(true);
  expect(services.agents.get(owner.id)).not.toBeNull();
  release();
  await worker;
  await deleting;
  await services.botMessages.tick();
  expect(database.sqlite.prepare('SELECT * FROM bot_messages').all()).toHaveLength(2);
});

test('unconfirmed peer-message cancellation retains all durable message references', async () => {
  const { services, database, owner, target } = await fixture();
  const cancel = vi
    .spyOn(services.sessions, 'cancelTurn')
    .mockRejectedValue(new Error('Peer stop unconfirmed'));

  await expect(services.deleteAgent(owner.id)).rejects.toThrow('Peer stop unconfirmed');
  expect(services.agents.get(owner.id)).not.toBeNull();
  expect(database.sqlite.prepare('SELECT * FROM bot_messages').all()).toHaveLength(2);
  expect(services.sessions.turns(target.id)).toHaveLength(2);
  expect(existsSync(target.session_file!)).toBe(true);
  cancel.mockRestore();
});
