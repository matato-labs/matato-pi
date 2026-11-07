import { expect, test, vi } from 'vitest';

import { createAgentsService } from '../src/domain/agents/index.ts';
import { ValidationError } from '../src/domain/settings/index.ts';
import { createAgentsRepository } from '../src/storage/agentsRepository.ts';
import { createSessionsRepository } from '../src/storage/sessionsRepository.ts';
import { storageFixture } from './storageFixtures.ts';

test('agent lifecycle normalizes fields, broadcasts, retains identity and current settings when archived', () => {
  const fixture = storageFixture();
  const changed = vi.fn();
  const service = createAgentsService({
    repository: createAgentsRepository(fixture),
    onChanged: changed,
  });
  const initial = service.create({
    name: ' Agent ',
    avatar_ref: ' AB ',
    instructions: '  Keep spacing\n',
    model: '  ',
  });
  const sessions = createSessionsRepository(fixture.sqlite);
  const session = sessions.forAgent(initial.id)!;

  expect(session).toMatchObject({
    agent_id: initial.id,
    name: 'Agent',
    source: 'general',
    status: 'idle',
    session_file: null,
  });
  expect(session.id).toMatch(/^[A-Za-z0-9_-]{12}$/);
  expect(initial).toMatchObject({
    name: 'Agent',
    avatar_ref: 'AB',
    model: null,
    thinking_level: null,
    archived_at: null,
    instructions: '  Keep spacing\n',
  });

  service.update(initial.id, { model: ' exact/model ' });

  const archived = service.archive(initial.id);
  const updated = service.update(initial.id, {
    instructions: 'Saved from stale form',
  });

  expect(updated).toMatchObject({
    archived_at: archived.archived_at,
    model: 'exact/model',
    inserted_at: initial.inserted_at,
  });
  expect(service.list()).toEqual([]);
  expect(service.list({ includeArchived: true })).toEqual([updated]);
  expect(changed).toHaveBeenCalledTimes(4);
  expect(() => service.requireActive(initial.id)).toThrow('Agent is archived or missing');
  expect(() => service.requireActive(-1)).toThrow('Agent is archived or missing');
  expect(sessions.forAgent(initial.id)).toEqual(session);
});

test('bot creation rolls back the bot if its session cannot be persisted', () => {
  const { agents, sqlite } = storageFixture();

  sqlite.exec(
    "CREATE TRIGGER rejectSession BEFORE INSERT ON remote_sessions BEGIN SELECT RAISE(ABORT, 'session rejected'); END",
  );

  expect(() => agents.create({ name: 'Rejected' })).toThrow('session rejected');
  expect(agents.list()).toEqual([]);
  expect(sqlite.prepare('SELECT * FROM remote_sessions').all()).toEqual([]);
});

test('case-sensitive name uniqueness includes archived profiles and failed edits leave data intact', () => {
  const { agents } = storageFixture();
  const existing = agents.create({ name: 'Duplicate' });
  const other = agents.create({ name: 'duplicate' });

  agents.archive(existing.id);

  expect(() => agents.create({ name: ' Duplicate ' })).toThrow(ValidationError);
  expect(() => agents.update(other.id, { name: 'Duplicate', instructions: 'lost change' })).toThrow(
    ValidationError,
  );
  expect(agents.get(other.id)?.instructions).toBe('');
  expect(agents.get(other.id)?.name).toBe('duplicate');
});

test.each([
  {},
  { name: '  ' },
  { name: 'x'.repeat(121) },
  { name: 'valid', avatar_ref: 'ABCD' },
  { name: 'valid', avatar_ref: '👋' },
  { name: 'valid', model: 'x'.repeat(241) },
  { name: 'valid', thinking_level: 'invented' },
  { name: 'valid', thinking_level: ' high ' },
  { name: 'valid', instructions: 'é'.repeat(32_769) },
])('rejects invalid profile %# without persistence', (input) => {
  const { agents } = storageFixture();

  expect(() => agents.create(input)).toThrow(ValidationError);
  expect(agents.list()).toEqual([]);
});

test('supports all thinking levels, unicode initials and exact instruction byte boundary', () => {
  const { agents } = storageFixture();
  const profile = agents.create({
    name: 'Unicode',
    avatar_ref: 'É42',
    instructions: 'é'.repeat(32_768),
  });

  for (const level of ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']) {
    expect(agents.update(profile.id, { thinking_level: level }).thinking_level).toBe(level);
  }

  expect(agents.update(profile.id, { instructions: null }).instructions).toBe('');
  expect(agents.get(profile.id)?.avatar_ref).toBe('É42');
});
