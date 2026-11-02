import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { expect, test } from 'vitest';

import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { openDatabase } from '../src/storage/database.js';
import { createDesktopConnectionsRepository } from '../src/storage/desktopConnectionsRepository.js';
import { temporaryDirectory } from './storageFixtures.js';

test.each([3, 4, 5])('desktop migration upgrades schema %i without losing data', (version) => {
  const root = temporaryDirectory();
  const migrations = join(root, 'migrations');
  cpSync(resolve('src/storage/migrations'), migrations, { recursive: true });
  const journalPath = join(migrations, 'meta/_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
    entries: Array<{ idx: number }>;
  };
  journal.entries = journal.entries.filter((entry) => entry.idx < version);
  writeFileSync(journalPath, JSON.stringify(journal));
  const path = join(root, 'previous.sqlite3');
  const previous = new Database(path);
  try {
    migrate(drizzle(previous), { migrationsFolder: migrations });
    previous.exec(
      "INSERT INTO configuration VALUES ('keep', 'application data', '2026-01-01', '2026-01-01')",
    );
    if (version === 4) {
      previous
        .prepare('INSERT INTO desktop_workspace VALUES (1, ?, ?)')
        .run(
          'office',
          JSON.stringify([{ id: 'office', name: 'Office', origin: 'https://office.example' }]),
        );
    }
    if (version === 5) {
      previous.exec(
        "INSERT INTO desktop_workspace VALUES (1, 'office'); INSERT INTO desktop_connections VALUES ('office', 'Office', 'https://office.example')",
      );
    }
  } finally {
    previous.close();
  }

  const upgraded = openDatabase(path);
  try {
    expect(upgraded.sqlite.prepare('SELECT * FROM __drizzle_migrations').all()).toHaveLength(6);
    expect(
      upgraded.sqlite.prepare("SELECT value FROM configuration WHERE key='keep'").get(),
    ).toEqual({ value: 'application data' });
    const repository = createDesktopConnectionsRepository(upgraded);
    expect(repository.read()).toEqual(
      version >= 4
        ? {
            activeId: 'office',
            remotes: [{ id: 'office', name: 'Office', origin: 'https://office.example' }],
          }
        : { activeId: 'local', remotes: [] },
    );
    expect(upgraded.sqlite.prepare('PRAGMA table_info(desktop_workspace)').all()).toEqual([
      expect.objectContaining({ name: 'id' }),
      expect.objectContaining({ name: 'active_id' }),
    ]);
    repository.write({
      activeId: 'office',
      remotes: [{ id: 'office', name: 'Office', origin: 'https://office.example' }],
    });
  } finally {
    upgraded.close();
  }

  const reopened = openDatabase(path);
  try {
    expect(reopened.sqlite.prepare('SELECT * FROM __drizzle_migrations').all()).toHaveLength(6);
    expect(createDesktopConnectionsRepository(reopened).read().activeId).toBe('office');
    expect(reopened.sqlite.prepare('SELECT * FROM desktop_connections').all()).toEqual([
      {
        id: 'office',
        name: 'Office',
        origin: 'https://office.example',
        created_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
        updated_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
      },
    ]);
    expect(
      reopened.sqlite.prepare("SELECT value FROM configuration WHERE key='keep'").get(),
    ).toEqual({ value: 'application data' });
  } finally {
    reopened.close();
  }
});
