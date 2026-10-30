import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createSessions, type SessionsDependencies } from '../src/domain/sessions/index.js';
import { openDatabase } from '../src/storage/database.js';
import { createSessionsRepository } from '../src/storage/sessionsRepository.js';
import { createTranscripts } from '../src/storage/transcripts.js';
import { createPi } from '../src/pi/index.js';

export function sessionFixture(overrides: Partial<SessionsDependencies> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sessions'));
  mkdirSync(join(root, 'history'));
  const database = openDatabase(join(root, 'data.sqlite'));
  const repository = createSessionsRepository(database.sqlite);
  const transcripts = createTranscripts({ sessionRoot: join(root, 'history'), storageRoot: root });
  const pi =
    overrides.pi ??
    createPi({
      executable: process.execPath,
      executableArgs: [resolve('tests/piFixture.mjs')],
      workingDirectory: root,
      environment: { ...process.env, FIXTURE_LOG: join(root, 'prompts.jsonl'), FIXTURE_CHILD: join(root, 'childPid') },
      commandTimeoutMs: 500,
      shutdownGraceMs: 30,
    });
  const sessions = createSessions({
    repository,
    transcripts,
    pi,
    getAgent: () => null,
    resolveSettings: () => ({ model: null, thinkingLevel: 'off' }),
    scanIntervalMs: 10,
    ...overrides,
  });
  return {
    root,
    database,
    repository,
    transcripts,
    pi,
    sessions,
    async close() {
      await Promise.all([sessions.close(), pi.close()]);
      database.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
