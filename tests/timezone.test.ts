import { join } from 'node:path';

import Database from 'better-sqlite3';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { Cron } from 'croner';
import { expect, onTestFinished, test, vi } from 'vitest';

import { createSettingsService, ValidationError } from '../src/domain/settings/index.ts';
import { createAutomationRuntime } from '../src/domain/automations/index.ts';
import { openDatabase } from '../src/storage/database.ts';
import { createSettingsRepository } from '../src/storage/settingsRepository.ts';
import { createSecretStoreFixture } from './secretStoreFixture.ts';
import { temporaryDirectory } from './storageFixtures.ts';
import { cronRecord } from './automationCronFixtures.ts';

test('timezone persists across restart, validates input and never enters agent overrides', () => {
  const path = join(temporaryDirectory(), 'timezone.sqlite3');
  const database = openDatabase(path);
  const settings = createSettingsService({
    repository: createSettingsRepository(database),
    secretStore: createSecretStoreFixture(),
  });

  expect(settings.get().timezone).toBe('Europe/Berlin');

  settings.update({ timezone: ' America/New_York ' });

  for (const timezone of ['', 'Invalid/Timezone', '+01:00', null]) {
    expect(() => settings.update({ timezone })).toThrow(ValidationError);
    expect(settings.get().timezone).toBe('America/New_York');
  }

  settings.update({ model: 'test/model' });

  expect(settings.get().timezone).toBe('America/New_York');
  expect(settings.resolve()).toEqual({ model: 'test/model', thinking_level: 'off' });

  database.close();

  const reopened = openDatabase(path);

  try {
    expect(createSettingsRepository(reopened).get().timezone).toBe('America/New_York');
  } finally {
    reopened.close();
  }
});

test('incremental migration keeps existing settings and gives them the default timezone', () => {
  const path = join(temporaryDirectory(), 'upgrade.sqlite3');
  const initial = readMigrationFiles({ migrationsFolder: 'src/storage/migrations' })[0];
  const previous = new Database(path);

  previous.exec('BEGIN');
  for (const statement of initial.sql) previous.exec(statement);

  previous.exec(
    'CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL, created_at NUMERIC)',
  );
  previous
    .prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)')
    .run(initial.hash, initial.folderMillis);
  previous.exec(
    "INSERT INTO settings (id, model, thinking_level, inserted_at, updated_at) VALUES (1, 'keep/model', 'high', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
  );
  previous.exec('COMMIT');
  previous.close();

  const upgraded = openDatabase(path);

  try {
    expect(createSettingsRepository(upgraded).get()).toMatchObject({
      model: 'keep/model',
      thinking_level: 'high',
      timezone: 'Europe/Berlin',
      inserted_at: '2026-01-01T00:00:00.000Z',
    });
    expect(upgraded.sqlite.prepare('SELECT * FROM __drizzle_migrations').all()).toHaveLength(9);
  } finally {
    upgraded.close();
  }
});

test('saving timezone replaces native schedules on the next watcher poll without restarting', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

  const database = openDatabase(join(temporaryDirectory(), 'scheduler.sqlite3'));
  const settings = createSettingsService({
    repository: createSettingsRepository(database),
    secretStore: createSecretStoreFixture(),
  });
  const resume = vi.spyOn(Cron.prototype, 'resume');
  const run = vi.fn(async () => {});
  const onError = vi.fn();
  const runtime = createAutomationRuntime({
    timezone: () => settings.get().timezone,
    load: () => [{ ...cronRecord, schedule: '30 2 * * *' }],
    run,
    onError,
  });

  onTestFinished(() => {
    runtime.stop();
    database.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  await runtime.start();

  const previous = resume.mock.contexts[0] as Cron;

  expect(previous.nextRun()?.toISOString()).toBe('2026-01-01T01:30:00.000Z');

  settings.update({ timezone: 'America/New_York' });
  await vi.advanceTimersByTimeAsync(5000);

  expect(previous.isStopped()).toBe(true);
  expect(resume).toHaveBeenCalledTimes(2);

  const current = resume.mock.contexts[1] as Cron;

  expect(current.nextRun()?.toISOString()).toBe('2026-01-01T07:30:00.000Z');
  expect(run).not.toHaveBeenCalled();
  expect(onError).not.toHaveBeenCalled();
});
