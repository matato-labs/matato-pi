import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import { openDatabase } from '../src/storage/database.js';
import { createAgentsRepository } from '../src/storage/agentsRepository.js';
import { createAgentsService } from '../src/domain/agents/index.js';

export function temporaryDirectory(): string {
  const root = mkdtempSync(join(tmpdir(), 'piBotStorage'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
export function storageFixture() {
  const path = join(temporaryDirectory(), 'database.sqlite3');
  const database = openDatabase(path);
  onTestFinished(() => {
    database.close();
  });
  const agents = createAgentsService({ repository: createAgentsRepository(database) });
  return { ...database, path, agents };
}
