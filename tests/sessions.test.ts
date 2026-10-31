import { afterEach, expect, test } from 'vitest';

import { readFileSync, writeFileSync, symlinkSync, existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

import { sessionFixture } from './sessionsFixture.js';
import type { SessionNotification } from '../src/domain/sessions/index.js';

const fixtures: Array<ReturnType<typeof sessionFixture>> = [];
const fixture = () => {
  const value = sessionFixture();

  fixtures.push(value);

  return value;
};

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((value) => value.close()));
});

test('bot session persists an empty header, resumes the same history and rejects deletion', async () => {
  const { sessions } = fixture();
  const session = await sessions.create();
  const path = session.session_file!;

  expect(JSON.parse(readFileSync(path, 'utf8')).id).toBe(session.pi_session_id);
  expect(sessions.snapshot(session.id).view.status).toBe('settled');

  await sessions.stop(session.id);
  await sessions.open(session.id);

  const turn = sessions.submitTurn(session.id, 'first', 'test', {
    message: 'Plan the next release with careful tests please',
  });

  expect((await sessions.waitTurn(turn.id)).status).toBe('completed');
  expect(sessions.get(session.id)?.name).toBe('Bot 1');
  expect((await sessions.createForAgent(session.agent_id)).id).toBe(session.id);

  await sessions.stop(session.id);

  expect(sessions.snapshot(session.id).view.messages).toHaveLength(2);
  await expect(sessions.delete(session.id)).rejects.toThrow('Bot sessions cannot be deleted');
  expect(sessions.get(session.id)?.id).toBe(session.id);
  expect(existsSync(path)).toBe(true);
});

test('registration only finds an already owned transcript and never changes ownership or metadata', async () => {
  const { root, sessions } = fixture();
  const session = await sessions.create();
  const file = session.session_file!;

  symlinkSync(file, join(root, 'history', 'alias.jsonl'));

  expect(
    sessions.register({
      session_file: join(root, 'history', 'alias.jsonl'),
      name: 'Renamed',
    }),
  ).toEqual(session);

  const imported = join(root, 'history', 'remote.jsonl');

  writeFileSync(imported, '{}\n');

  expect(() => sessions.register({ session_file: imported })).toThrow(
    'must already belong to a bot',
  );

  const outside = join(root, 'outside');

  writeFileSync(outside, '{}\n');
  symlinkSync(outside, join(root, 'history', 'escape'));

  expect(() => sessions.register({ session_file: join(root, 'history', 'escape') })).toThrow(
    'Invalid session path',
  );
  expect(sessions.list()).toHaveLength(1);
});

test('list scopes, searches, paginates and orders pins while metadata preserves activity', async () => {
  const { sessions, repository } = fixture();
  const first = await sessions.create({ start: false, name: 'One' });
  const second = await sessions.create({ start: false, name: 'Two' });

  repository.update(first.id, { last_activity_at: '2026-01-01T00:00:00.001Z' });
  repository.update(second.id, {
    last_activity_at: '2026-01-01T00:00:00.009Z',
  });

  expect(sessions.list({}).map((item) => item.id)).toEqual([second.id, first.id]);
  expect(sessions.list({ agentId: first.agent_id }).map((item) => item.id)).toEqual([first.id]);
  expect(sessions.list({ agentId: null })).toEqual([]);

  sessions.pin(first.id);

  expect(sessions.list({ limit: 1 })[0]?.id).toBe(first.id);
  expect(sessions.list({ search: ' TWO ', limit: 1 })[0]?.id).toBe(second.id);

  sessions.archive(first.id);

  expect(sessions.list({ archived: true })[0]?.id).toBe(first.id);
  expect(sessions.rename(first.id, 'Renamed').last_activity_at).toBe('2026-01-01T00:00:00.001Z');
});

test('missing mapped history is never replaced; referenced deletion does not stop active runtime', async () => {
  const { sessions, database } = fixture();
  const session = await sessions.create();

  database.sqlite.exec(
    `INSERT INTO automations(agent_id,session_id,job_name,schedule,user_prompt,inserted_at,updated_at) VALUES(${session.agent_id},'${session.id}','job','* * * * *','x','2026-01-01','2026-01-01')`,
  );

  await expect(sessions.delete(session.id)).rejects.toThrow('Bot sessions cannot be deleted');
  expect(sessions.peerContext(session.id).status).toBe('settled');

  await sessions.stop(session.id);
  unlinkSync(session.session_file!);

  await expect(sessions.open(session.id)).rejects.toThrow('Session file not found');
  expect(sessions.get(session.id)?.session_file).toBe(session.session_file);
});

test('dialog responses fence stale IDs and model/thinking updates appear in snapshots', async () => {
  const { sessions } = fixture();
  const session = await sessions.create();
  const turn = sessions.submitTurn(session.id, 'dialog', 'web', {
    message: 'dialog',
  });

  await expect.poll(() => sessions.snapshot(session.id).view.dialog?.id).toBe('dialog1');
  await expect(
    sessions.respond(session.id, {
      type: 'extension_ui_response',
      id: 'stale',
      confirmed: true,
    }),
  ).rejects.toThrow('no longer pending');

  await sessions.respond(session.id, {
    type: 'extension_ui_response',
    id: 'dialog1',
    confirmed: true,
  });

  expect((await sessions.waitTurn(turn.id)).status).toBe('completed');

  await sessions.command(session.id, {
    type: 'set_model',
    provider: 'fixture',
    modelId: 'test',
  });
  await sessions.command(session.id, {
    type: 'set_thinking_level',
    level: 'high',
  });

  expect(sessions.snapshot(session.id).view.thinking_level).toBe('high');
  expect(await sessions.availableModels(session.id)).toEqual([{ id: 'test', provider: 'fixture' }]);
});

test('slow subscribers get bounded resync instead of blocking persistence', async () => {
  const { sessions } = fixture();
  const session = await sessions.create();
  const notifications: Array<SessionNotification> = [];
  let release = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const unsubscribe = sessions.subscribe(session.id, async (notification) => {
    notifications.push(notification);
    await blocked;
  });

  for (let index = 0; index < 140; index++)
    sessions.submitTurn(session.id, `queued:${index}`, 'test', {
      message: 'wait',
    });

  await expect.poll(() => notifications.length).toBeGreaterThan(0);

  release();

  await expect.poll(() => notifications.some((item) => item.update.type === 'resync')).toBe(true);
  expect(notifications.length).toBeLessThan(140);

  unsubscribe();
});
