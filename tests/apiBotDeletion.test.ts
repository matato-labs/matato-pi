import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, vi } from 'vitest';

import {
  botMessages,
  channelBindings,
  channelDeliveries,
  channelEvents,
} from '../src/storage/schema.ts';
import { apiFixture } from './apiFixture.ts';

async function internalFixture() {
  const fixture = await apiFixture();
  const { services } = fixture;
  const caller = services.agents.create({ name: 'Caller' });
  const other = services.agents.create({ name: 'Other' });
  const session = await services.sessions.createForAgent(caller.id);
  const context = services.sessions.peerContext(session.id);
  const token = services.bridge.issue(session.id, caller.id, context.generation);
  const headers = { authorization: `Bearer ${token}`, 'x-matato-pi-session': session.id };

  return { ...fixture, caller, other, session, context, headers };
}

async function populatedFixture() {
  const fixture = await apiFixture();
  const { services, database } = fixture;
  const connection = await services.channels.saveIntegration('discord', 'secret', ['sender']);
  const bot = services.agents.get(connection.agent_id)!;
  const other = services.agents.create({ name: 'Keep' });
  const session = await services.sessions.createForAgent(bot.id);
  const otherSession = await services.sessions.createForAgent(other.id);
  const turn = services.sessions.submitTurn(session.id, 'web:owned', 'web', { message: 'Owned' });
  const keptTurn = services.sessions.submitTurn(otherSession.id, 'web:keep', 'web', {
    message: 'Keep',
  });
  const job = services.automations.create({
    agent_id: bot.id,
    job_name: 'delete job',
    schedule: '0 9 * * *',
    user_prompt: 'Owned',
  });
  const stamp = { inserted_at: new Date().toISOString(), updated_at: new Date().toISOString() };
  const binding = database.db
    .insert(channelBindings)
    .values({
      connection_id: connection.id,
      channel_key: 'channel',
      scope_key: 'scope',
      session_id: session.id,
      ...stamp,
    })
    .returning()
    .get();

  database.db
    .insert(channelEvents)
    .values({
      connection_id: connection.id,
      binding_id: binding.id,
      event_key: 'owned',
      connection_epoch: connection.epoch,
      payload: '{}',
      state: 'completed',
      ...stamp,
    })
    .run();
  database.db
    .insert(channelDeliveries)
    .values({
      connection_id: connection.id,
      binding_id: binding.id,
      source_key: 'owned',
      purpose: 'reply',
      connection_epoch: connection.epoch,
      destination: '{}',
      state: 'sent',
      ...stamp,
    })
    .run();
  database.db
    .insert(botMessages)
    .values([
      {
        id: 'owned-message',
        source_session_id: session.id,
        recipient_id: other.id,
        session_id: otherSession.id,
        generation: 'g',
        message: 'Owned',
        status: 'completed',
        ...stamp,
      },
      {
        id: 'kept-message',
        source_session_id: otherSession.id,
        recipient_id: other.id,
        generation: 'g',
        message: 'Keep',
        status: 'completed',
        ...stamp,
      },
    ])
    .run();

  return { ...fixture, bot, other, session, otherSession, turn, keptTurn, job, connection };
}

test('UI deletion retains all bot records and transcript but hides the bot without affecting survivors', async () => {
  const {
    app,
    services,
    database,
    bot,
    other,
    session,
    otherSession,
    turn,
    keptTurn,
    job,
    connection,
  } = await populatedFixture();
  const file = session.session_file!;
  const keptFile = readFileSync(otherSession.session_file!, 'utf8');

  expect(existsSync(file)).toBe(true);
  const result = await app.inject({ method: 'DELETE', url: `/api/ui/agents/${bot.id}` });

  expect(result.statusCode, result.body).toBe(204);
  expect(result.body).toBe('');
  expect(services.agents.get(bot.id)).toBeNull();
  expect(services.sessions.get(session.id)).toBeNull();
  expect(services.sessions.getTurn(turn.id)).toBeNull();
  expect(services.automations.get(job.id)).toBeNull();
  expect(existsSync(file)).toBe(true);
  expect(
    database.sqlite.prepare('SELECT deleted_at FROM agents WHERE id = ?').get(bot.id),
  ).toMatchObject({ deleted_at: expect.any(String) });
  expect(services.agents.list({ includeArchived: true }).map((item) => item.id)).not.toContain(
    bot.id,
  );
  for (const table of [
    'channel_connections',
    'channel_bindings',
    'channel_events',
    'channel_deliveries',
  ])
    expect(database.sqlite.prepare(`SELECT * FROM ${table}`).all()).toHaveLength(1);
  expect(database.sqlite.prepare('SELECT id FROM bot_messages ORDER BY id').all()).toEqual([
    { id: 'kept-message' },
    { id: 'owned-message' },
  ]);
  expect(database.sqlite.prepare('SELECT * FROM secret_metadata').all()).toHaveLength(1);
  expect(services.agents.get(other.id)).toEqual(other);
  expect(services.sessions.get(otherSession.id)).not.toBeNull();
  expect(services.sessions.getTurn(keptTurn.id)).toMatchObject({
    id: keptTurn.id,
    session_id: otherSession.id,
    input: { message: 'Keep' },
  });
  expect(readFileSync(otherSession.session_file!, 'utf8')).toBe(keptFile);
  await expect(services.sessions.open(session.id)).rejects.toThrow();
  await expect(services.channels.connect(connection.id)).rejects.toThrow();
  await services.botMessages.tick();
  await services.channels.flush();
  expect(services.agents.get(bot.id)).toBeNull();
  expect(database.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});

test('missing and repeated deletes return 404; the archive route no longer exists', async () => {
  const { app, services } = await apiFixture();
  const bot = services.agents.create({ name: 'Delete' });

  expect(
    (await app.inject({ method: 'POST', url: `/api/ui/agents/${bot.id}/archive` })).statusCode,
  ).toBe(404);
  for (const id of ['NaN', '0', '99999'])
    expect((await app.inject({ method: 'DELETE', url: `/api/ui/agents/${id}` })).statusCode).toBe(
      404,
    );
  expect((await app.inject({ method: 'DELETE', url: `/api/ui/agents/${bot.id}` })).statusCode).toBe(
    204,
  );
  expect((await app.inject({ method: 'DELETE', url: `/api/ui/agents/${bot.id}` })).statusCode).toBe(
    404,
  );
});

test.each(['self', 'id'])(
  'internal deletion supports %s and stops the requester safely',
  async (target) => {
    const { app, services, caller, session, headers } = await internalFixture();
    const result = await app.inject({
      method: 'DELETE',
      url: `/api/internal/agents/${target === 'self' ? 'self' : caller.id}`,
      headers,
    });

    expect(result.statusCode, result.body).toBe(204);
    expect(services.agents.get(caller.id)).toBeNull();
    expect(services.sessions.get(session.id)).toBeNull();
    expect(() => services.sessions.peerContext(session.id)).toThrow();
  },
);

test('internal deletion authenticates before parsing and rechecks source before side effects', async () => {
  const { app, services, other, headers, context } = await internalFixture();
  const request = (auth = headers, body?: string) =>
    app.inject({
      method: 'DELETE',
      url: `/api/internal/agents/${other.id}`,
      headers: { ...auth, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { payload: body }),
    });

  expect((await request({ ...headers, authorization: '' }, '{')).statusCode).toBe(401);
  expect((await request({ ...headers, 'x-matato-pi-session': 'forged' }, '{')).statusCode).toBe(
    403,
  );
  expect(
    (
      await request(
        { ...headers, authorization: `Bearer ${services.bridge.issue('', null, 'standalone')}` },
        '{',
      )
    ).statusCode,
  ).toBe(403);
  vi.spyOn(services.sessions, 'peerContext')
    .mockReturnValueOnce(context)
    .mockReturnValue({ ...context, generation: 'stale' });
  expect((await request(headers, '{}')).statusCode).toBe(403);
  expect(services.agents.get(other.id)).toEqual(other);
});

test('a bot can delete another bot while its own session remains available', async () => {
  const { app, services, other, caller, session, headers } = await internalFixture();

  expect(
    (await app.inject({ method: 'DELETE', url: `/api/internal/agents/${other.id}`, headers }))
      .statusCode,
  ).toBe(204);
  expect(services.agents.get(other.id)).toBeNull();
  expect(services.sessions.peerContext(session.id).agent_id).toBe(caller.id);
});

test('deletion fences enqueue, open, credentials and duplicate deletion while shutdown yields', async () => {
  const { app, services, pi } = await apiFixture();
  const bot = services.agents.create({ name: 'Active' });
  const start = pi.start.bind(pi);
  let release = () => {};
  const stopping = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered = () => {};
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });

  vi.spyOn(pi, 'start').mockImplementation((options) => {
    const runtime = start(options);

    return {
      ...runtime,
      stop: async () => {
        entered();
        await stopping;
        await runtime.stop();
      },
    };
  });
  const session = await services.sessions.createForAgent(bot.id);
  const turn = services.sessions.submitTurn(session.id, 'web:active', 'web', { message: 'Active' });

  await expect.poll(() => services.sessions.getTurn(turn.id)?.status).toBe('waiting');

  const waited = services.sessions.waitTurn(turn.id).catch((error: Error) => error.message);
  const deleting = app.inject({ method: 'DELETE', url: `/api/ui/agents/${bot.id}` });
  const resultPromise = deleting.then((result) => result);

  await started;
  expect(() =>
    services.sessions.submitTurn(session.id, 'web:race', 'web', { message: 'No' }),
  ).toThrow('Session is stopping');
  await expect(services.sessions.open(session.id)).rejects.toThrow('Session is stopping');
  expect(() => services.sessions.peerContext(session.id)).toThrow();
  expect((await app.inject({ method: 'DELETE', url: `/api/ui/agents/${bot.id}` })).statusCode).toBe(
    409,
  );
  expect(services.agents.get(bot.id)).not.toBeNull();
  release();
  expect((await resultPromise).statusCode).toBe(204);
  expect(services.sessions.getTurn(turn.id)).toBeNull();
  expect(await waited).toBe('Turn was deleted');
});

test('unconfirmed runtime shutdown retains durable data and transcript', async () => {
  const { app, services, pi } = await apiFixture();
  const bot = services.agents.create({ name: 'Failed stop' });
  const start = pi.start.bind(pi);
  const stop = vi.fn<() => Promise<void>>().mockRejectedValue(new Error('Unconfirmed shutdown'));

  vi.spyOn(pi, 'start').mockImplementation((options) => ({ ...start(options), stop }));
  const session = await services.sessions.createForAgent(bot.id);
  const turn = services.sessions.submitTurn(session.id, 'web:failure', 'web', { message: 'Keep' });
  const result = await app.inject({ method: 'DELETE', url: `/api/ui/agents/${bot.id}` });

  stop.mockResolvedValue();
  expect(result.statusCode).toBe(500);
  expect(services.agents.get(bot.id)).toEqual(bot);
  expect(services.sessions.get(session.id)).not.toBeNull();
  expect(services.sessions.getTurn(turn.id)).not.toBeNull();
  expect(existsSync(session.session_file!)).toBe(true);
});

test('database failure rolls back the tombstone and retains all rows and transcript', async () => {
  const { app, database, services, bot, session, turn, job, connection } = await populatedFixture();
  const content = readFileSync(session.session_file!, 'utf8');

  database.sqlite.exec(
    `CREATE TRIGGER reject_bot_deletion BEFORE UPDATE OF deleted_at ON agents BEGIN SELECT RAISE(ABORT, 'blocked'); END`,
  );
  const result = await app.inject({ method: 'DELETE', url: `/api/ui/agents/${bot.id}` });

  expect(result.statusCode).toBe(500);
  expect(services.agents.get(bot.id)).toEqual(bot);
  expect(services.sessions.getTurn(turn.id)).not.toBeNull();
  expect(services.automations.get(job.id)).not.toBeNull();
  expect(services.channels.listConnections().map((item) => item.id)).toContain(connection.id);
  expect(database.sqlite.prepare('SELECT id FROM channel_events').all()).toHaveLength(1);
  expect(database.sqlite.prepare('SELECT id FROM channel_deliveries').all()).toHaveLength(1);
  expect(database.sqlite.prepare('SELECT id FROM bot_messages').all()).toHaveLength(2);
  expect(readFileSync(session.session_file!, 'utf8')).toBe(content);
});

test.each(['outside', 'symlink'])(
  'deletion preserves %s transcript paths without opening or deleting files',
  async (kind) => {
    const { app, services, repository, root } = await apiFixture();
    const bot = services.agents.create({ name: 'Unsafe file' });
    const session = await services.sessions.createForAgent(bot.id, { start: false });
    const outside = join(root, 'outside.jsonl');
    const path = kind === 'symlink' ? join(root, 'history', 'link.jsonl') : outside;

    writeFileSync(outside, 'keep');
    if (kind === 'symlink') symlinkSync(outside, path);
    repository.update(session.id, { session_file: path });
    expect(
      (await app.inject({ method: 'DELETE', url: `/api/ui/agents/${bot.id}` })).statusCode,
    ).toBe(204);
    expect(readFileSync(outside, 'utf8')).toBe('keep');
    expect(services.agents.get(bot.id)).toBeNull();
    expect(services.sessions.get(session.id)).toBeNull();
  },
);

test('channel shutdown failure retains bot rows and transcript', async () => {
  const { app, services, bot, session, connection } = await populatedFixture();

  vi.spyOn(services.channels, 'disconnect').mockRejectedValue(
    new Error('Provider stop unconfirmed'),
  );
  const response = await app.inject({ method: 'DELETE', url: `/api/ui/agents/${bot.id}` });

  expect(response.statusCode).toBe(500);
  expect(services.agents.get(bot.id)).toEqual(bot);
  expect(services.channels.listConnections().map((item) => item.id)).toContain(connection.id);
  expect(existsSync(session.session_file!)).toBe(true);
});

test('scoped channel drain failure retains bot rows and transcript', async () => {
  const { app, services, bot, session } = await populatedFixture();

  vi.spyOn(services.channels, 'drainCancelled').mockRejectedValue(
    new Error('Channel drain failed'),
  );
  const response = await app.inject({ method: 'DELETE', url: `/api/ui/agents/${bot.id}` });

  expect(response.statusCode).toBe(500);
  expect(services.agents.get(bot.id)).toEqual(bot);
  expect(services.sessions.get(session.id)).not.toBeNull();
  expect(existsSync(session.session_file!)).toBe(true);
});

test('channel changes during deletion prevent the database commit', async () => {
  const { app, services, bot, connection } = await populatedFixture();

  vi.spyOn(services.channels, 'drainCancelled').mockImplementation(async () => {
    services.channels.configureConnection({ id: connection.id, enabled: true });
  });
  const response = await app.inject({ method: 'DELETE', url: `/api/ui/agents/${bot.id}` });

  expect(response.statusCode).toBe(409);
  expect(services.agents.get(bot.id)).toEqual(bot);
});

test('canonical transcript aliases cannot delete another bot transcript', async () => {
  const { app, services, repository, root } = await apiFixture();
  const owner = services.agents.create({ name: 'Alias owner' });
  const other = services.agents.create({ name: 'Real owner' });
  const session = await services.sessions.createForAgent(owner.id, { start: false });
  const kept = await services.sessions.createForAgent(other.id);
  const alias = join(root, 'historyAlias');

  symlinkSync(join(root, 'history'), alias);
  repository.update(session.id, { session_file: join(alias, `${kept.id}.jsonl`) });
  const content = readFileSync(kept.session_file!, 'utf8');
  const response = await app.inject({ method: 'DELETE', url: `/api/ui/agents/${owner.id}` });

  expect(response.statusCode).toBe(204);
  expect(services.agents.get(owner.id)).toBeNull();
  expect(services.sessions.get(kept.id)).not.toBeNull();
  expect(readFileSync(kept.session_file!, 'utf8')).toBe(content);
});

test('archived nondeleted bots remain readable and can be soft deleted', async () => {
  const { app, services } = await apiFixture();
  const bot = services.agents.create({ name: 'Legacy archived bot' });
  const session = await services.sessions.createForAgent(bot.id);

  services.agents.archive(bot.id);
  expect(services.agents.list({ includeArchived: true }).map((item) => item.id)).toContain(bot.id);
  expect(services.sessions.get(session.id)).not.toBeNull();
  expect((await app.inject({ method: 'DELETE', url: `/api/ui/agents/${bot.id}` })).statusCode).toBe(
    204,
  );
  expect(services.agents.get(bot.id)).toBeNull();
  expect(services.sessions.get(session.id)).toBeNull();
  expect(existsSync(session.session_file!)).toBe(true);
});
