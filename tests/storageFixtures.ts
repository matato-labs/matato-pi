import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { onTestFinished } from 'vitest';

import { openDatabase } from '../src/storage/database.ts';
import { createAgentsRepository } from '../src/storage/agentsRepository.ts';
import { createAgentsService } from '../src/domain/agents/index.ts';

/**
 * Creates a storage directory that is removed after the test.
 * @returns The temporary directory path.
 */
export function temporaryDirectory(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'matatoPiStorage')));

  onTestFinished(() => rmSync(root, { recursive: true, force: true }));

  return root;
}

/**
 * Opens a temporary database and registers automatic cleanup.
 * @returns Database handles, its path, and the agent service.
 */
export function storageFixture() {
  const path = join(temporaryDirectory(), 'database.sqlite3');
  const database = openDatabase(path);

  onTestFinished(() => {
    database.close();
  });

  const agents = createAgentsService({ repository: createAgentsRepository(database) });

  return { ...database, path, agents };
}
