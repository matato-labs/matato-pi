import { expect, test } from 'vitest';

import { openDatabase } from '../src/storage/database.ts';
import { createSubscriptionsRepository } from '../src/storage/subscriptionsRepository.ts';
import { subscriptionsFixture } from './subscriptionsFixtures.ts';

async function runningFixture() {
  const f = subscriptionsFixture();
  const record = await f.service.create(f.agent.id, f.input);

  f.repository.state(record.id, record.generation, 'running');

  return { ...f, record };
}

test('SQLite rollback preserves checkpoint at unresolved capacity; resolved turns release only unresolved capacity', async () => {
  const f = await runningFixture();

  for (let index = 0; index < 100; index++)
    f.repository.accept(
      f.record.id,
      1,
      { id: String(index), text: 'work', checkpoint: String(index) },
      { message: 'work' },
    );

  expect(() =>
    f.repository.accept(
      f.record.id,
      1,
      { id: 'overflow', text: 'work', checkpoint: '100' },
      { message: 'work' },
    ),
  ).toThrow('capacity');
  expect(f.repository.get(f.record.id)?.checkpoint).toBe('99');
  expect(f.repository.events(f.record.id)).toHaveLength(100);
  expect(() =>
    f.repository.accept(
      f.record.id,
      1,
      { id: '99', text: 'work', checkpoint: '99' },
      { message: 'new input ignored' },
    ),
  ).not.toThrow();
  expect(f.repository.events(f.record.id).find((event) => event.event_id === '99')?.input).toEqual({
    message: 'work',
  });
  f.repository.link(f.record.id, '0', 'turn-zero', 'uncertain');
  expect(() =>
    f.repository.accept(f.record.id, 1, { id: 'overflow', text: 'work' }, { message: 'work' }),
  ).toThrow('capacity');
  f.repository.turnState(f.record.id, '0', 'completed');
  f.repository.accept(
    f.record.id,
    1,
    { id: 'overflow', text: 'work', checkpoint: '100' },
    { message: 'work' },
  );
  expect(f.repository.events(f.record.id)).toHaveLength(101);
  expect(f.repository.get(f.record.id)?.checkpoint).toBe('100');
});

test('SQLite rejects visibly at 1000 total even when all accepted turns completed', async () => {
  const f = await runningFixture();

  for (let index = 0; index < 1000; index++) {
    const eventId = String(index);

    f.repository.accept(
      f.record.id,
      1,
      { id: eventId, text: 'work', checkpoint: String(index) },
      { message: 'work' },
    );
    f.repository.link(f.record.id, eventId, `turn-${index}`, 'completed');
  }
  expect(() =>
    f.repository.accept(
      f.record.id,
      1,
      { id: 'overflow', text: 'work', checkpoint: '1000' },
      { message: 'work' },
    ),
  ).toThrow('capacity');
  expect(f.repository.get(f.record.id)?.checkpoint).toBe('999');
  expect(f.repository.events(f.record.id)).toHaveLength(1000);
});

test('pending inbox retains acceptance order rather than event id order', async () => {
  const f = await runningFixture();

  f.repository.accept(
    f.record.id,
    1,
    { id: 'z-last-alphabetically', text: 'first' },
    { message: 'first' },
  );
  f.repository.accept(
    f.record.id,
    1,
    { id: 'a-first-alphabetically', text: 'second' },
    { message: 'second' },
  );
  expect(f.repository.events(f.record.id).map((event) => event.input.message)).toEqual([
    'first',
    'second',
  ]);
});

test('SQLite generation and active-owner fences reject stale admissions transactionally', async () => {
  const f = await runningFixture();

  f.repository.fence(f.record.id, 'stopped');
  expect(() =>
    f.repository.accept(
      f.record.id,
      1,
      { id: 'old', text: 'work', checkpoint: '1' },
      { message: 'work' },
    ),
  ).toThrow('fenced');
  f.repository.state(f.record.id, 2, 'running');
  f.agents.archive(f.agent.id);
  expect(() =>
    f.repository.accept(
      f.record.id,
      2,
      { id: 'archived', text: 'work', checkpoint: '2' },
      { message: 'work' },
    ),
  ).toThrow('inactive');
  expect(f.repository.events(f.record.id)).toEqual([]);
  expect(f.repository.get(f.record.id)?.checkpoint).toBeNull();
  f.repository.state(f.record.id, 1, 'running');
  expect(f.repository.get(f.record.id)?.generation).toBe(2);
});

test('generated migration and inbox survive database reopen with exact prepared input and checkpoint', async () => {
  const f = await runningFixture();
  const event = { id: 'replay', text: 'durable input', checkpoint: 'abc' };

  f.repository.accept(f.record.id, 1, event, { message: 'immutable prepared input' });
  const second = openDatabase(f.path);

  try {
    const reopened = createSubscriptionsRepository(second);

    expect(reopened.get(f.record.id)).toMatchObject({
      artifact: f.record.artifact,
      checkpoint: 'abc',
    });
    expect(reopened.events(f.record.id)).toEqual([
      expect.objectContaining({
        event_id: 'replay',
        input: { message: 'immutable prepared input' },
        source_key: `subscription:${f.record.id}:replay`,
        turn_id: null,
      }),
    ]);
    expect(second.sqlite.pragma('foreign_key_check')).toEqual([]);
    expect(() =>
      reopened.accept(f.record.id, 1, { ...event, checkpoint: 'conflict' }, { message: 'changed' }),
    ).toThrow('conflicts');
    expect(reopened.get(f.record.id)?.checkpoint).toBe('abc');
  } finally {
    second.close();
  }
});
