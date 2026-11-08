import { join } from 'node:path';

import { expect, test, vi } from 'vitest';

import { createChannelMedia } from '../src/channel/ingress/mediaBridge.ts';
import { createMediaStore } from '../src/channel/ingress/mediaStore.ts';
import { apiFixture } from './apiFixture.ts';
import { existsSync } from 'node:fs';
import { gate } from './agentDeletionChannelFixtures.ts';

async function fixture() {
  const f = await apiFixture();
  const connection = await f.services.channels.saveIntegration('discord', 'secret', ['sender']);
  const bot = f.services.agents.get(connection.agent_id)!;
  const other = f.services.agents.create({ name: 'Survivor' });
  const session = await f.services.sessions.createForAgent(bot.id);
  const job = f.services.automations.create({
    agent_id: bot.id,
    job_name: 'owned',
    schedule: '0 9 * * *',
    user_prompt: 'Work',
  });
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
  const event = f.channelRepository.insertEvent({
    connection_id: connection.id,
    binding_id: binding.id,
    event_key: 'owned',
    connection_epoch: connection.epoch,
    binding_epoch: binding.epoch,
    payload: {
      event_key: 'owned',
      kind: 'message',
      actor_key: 'sender',
      channel_key: 'room',
      text: 'Hello',
    },
    state: 'completed',
    turn_id: null,
    prepared_input: null,
    media_artifacts: {},
    error: null,
    interaction_ack_state: null,
    admission_session_id: session.id,
  });

  return { ...f, connection, bot, other, session, job, event };
}

test('deletion preserves retained and candidate media through scoped drain and recovery', async () => {
  const f = await fixture();
  const files = createMediaStore(join(f.root, 'media'));
  const retained = files.admit(Buffer.from('retained'), () => {});
  const candidate = files.admit(Buffer.from('candidate'), () => {});
  const artifacts = { [retained.id]: true, [candidate.id]: false };

  f.channelRepository.updateEvent(f.event.id, { media_artifacts: artifacts });
  const media = createChannelMedia({
    repository: f.channelRepository,
    root: join(f.root, 'media'),
    token: async () => null,
  });
  const drain = f.services.channels.drainCancelled.bind(f.services.channels);

  vi.spyOn(f.services.channels, 'drainCancelled').mockImplementation(async (scope) => {
    await drain(scope);
    for (const id of scope.eventIds) await media.cleanup(id);
    await media.recover();
  });
  await f.services.deleteAgent(f.bot.id);
  await media.recover();
  await media.stop();
  expect(files.read(retained.id).data.toString()).toBe('retained');
  expect(files.read(candidate.id).data.toString()).toBe('candidate');
  expect(f.database.sqlite.prepare('SELECT media_artifacts FROM channel_events').get()).toEqual({
    media_artifacts: JSON.stringify(artifacts),
  });
});

test('deleted owners reject known IDs and stale credentials while survivors remain usable', async () => {
  const f = await fixture();
  const context = f.services.sessions.peerContext(f.session.id);
  const token = f.services.bridge.issue(f.session.id, f.bot.id, context.generation);
  const headers = { authorization: `Bearer ${token}`, 'x-matato-pi-session': f.session.id };

  await f.services.deleteAgent(f.bot.id);
  for (const url of [`/api/ui/sessions/${f.session.id}/snapshot`, `/api/automations/${f.job.id}`])
    expect((await f.app.inject({ method: 'GET', url })).statusCode).toBe(404);
  expect(
    (await f.app.inject({ method: 'DELETE', url: `/api/internal/agents/${f.other.id}`, headers }))
      .statusCode,
  ).toBe(403);
  expect(() =>
    f.services.sessions.submitTurn(f.session.id, 'stale', 'web', { message: 'No' }),
  ).toThrow();
  expect(() => f.services.automations.update(f.job.id, { user_prompt: 'No' })).toThrow();
  await expect(f.services.automations.run(f.job.id)).rejects.toThrow();
  expect(() =>
    f.services.channels.configureConnection({ id: f.connection.id, enabled: true }),
  ).toThrow();
  expect(f.services.channels.listConnections()).toEqual([]);
  expect(f.channelRepository.getConnection(f.connection.id)).toBeUndefined();
  expect(f.channelRepository.listEvents()).toEqual([]);
  expect(f.channelRepository.listBindings()).toEqual([]);
  expect(f.channelRepository.listDeliveries()).toEqual([]);
  expect(f.services.agents.get(f.other.id)).toEqual(f.other);
});

test('deletion preserves a new transcript when concurrent startup fails', async () => {
  const f = await apiFixture();
  const bot = f.services.agents.create({ name: 'Starting' });
  const session = await f.services.sessions.createForAgent(bot.id, { start: false });
  const entered = gate();
  const release = gate();
  const start = f.pi.start.bind(f.pi);

  vi.spyOn(f.pi, 'start').mockImplementation((options) => ({
    ...start(options),
    request: async () => {
      entered.resolve();
      await release.promise;
      throw new Error('Startup failed');
    },
  }));
  const opening = f.services.sessions.open(session.id).catch((error: Error) => error.message);

  await entered.promise;
  const file = f.repository.get(session.id)!.session_file!;
  const deleting = f.services.deleteAgent(bot.id);

  release.resolve();
  await deleting;
  expect(await opening).toBe('Startup failed');
  expect(f.services.sessions.get(session.id)).toBeNull();
  expect(existsSync(file)).toBe(true);
  expect(
    f.database.sqlite
      .prepare('SELECT session_file FROM remote_sessions WHERE id = ?')
      .get(session.id),
  ).toEqual({ session_file: file });
});
