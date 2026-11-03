import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { expect, test } from 'vitest';

import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { createAgentsRepository } from '../src/storage/agentsRepository.js';
import { openDatabase } from '../src/storage/database.js';
import { createDesktopConnectionsRepository } from '../src/storage/desktopConnectionsRepository.js';
import { temporaryDirectory } from './storageFixtures.js';

test('bot groups migration preserves agents and desktop connections from main', () => {
  const root = temporaryDirectory();
  const migrations = join(root, 'migrations');
  cpSync(resolve('src/storage/migrations'), migrations, { recursive: true });
  const journalPath = join(migrations, 'meta/_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
    entries: Array<{ idx: number }>;
  };
  journal.entries = journal.entries.filter((entry) => entry.idx < 4);
  writeFileSync(journalPath, JSON.stringify(journal));
  const path = join(root, 'previous.sqlite3');
  const previous = new Database(path);

  try {
    migrate(drizzle(previous), { migrationsFolder: migrations });
    previous.exec(
      "INSERT INTO agents (name,inserted_at,updated_at) VALUES ('Helper','2026-01-01','2026-01-01')",
    );
    previous.exec(
      "INSERT INTO desktop_connections VALUES ('office','Office','https://office.example','2026-01-01','2026-01-01')",
    );
    previous.exec("INSERT INTO desktop_workspace (id,active_id) VALUES (1,'office')");
  } finally {
    previous.close();
  }

  const upgraded = openDatabase(path);

  try {
    const agents = createAgentsRepository(upgraded);
    expect(agents.list(false)).toEqual([
      expect.objectContaining({ name: 'Helper', bot_group_id: null, is_main: false }),
    ]);
    const group = agents.createGroup('Work');
    const agent = agents.list(false)[0]!;
    agents.update(agent.id, { ...agent, bot_group_id: group.id, is_main: true });
    expect(agents.get(agent.id)).toMatchObject({
      name: 'Helper',
      bot_group_id: group.id,
      is_main: true,
    });
    expect(createDesktopConnectionsRepository(upgraded).read()).toEqual({
      activeId: 'office',
      remotes: [{ id: 'office', name: 'Office', origin: 'https://office.example' }],
    });
    expect(upgraded.sqlite.prepare('SELECT * FROM __drizzle_migrations').all()).toHaveLength(
      readMigrationFiles({ migrationsFolder: 'src/storage/migrations' }).length,
    );
  } finally {
    upgraded.close();
  }
});
