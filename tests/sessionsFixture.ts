import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { createAgentsService } from '../src/domain/agents/index.ts';
import {
  createSessions,
  type CreateSessionOptions,
  type SessionsDependencies,
} from '../src/domain/sessions/index.ts';
import { createAgentsRepository } from '../src/storage/agentsRepository.ts';
import { openDatabase } from '../src/storage/database.ts';
import { createSessionsRepository } from '../src/storage/sessionsRepository.ts';
import { createTranscripts } from '../src/storage/transcripts.ts';
import { createPi } from '../src/pi/index.ts';

/**
 * Creates session services with temporary storage and a fixture Pi process.
 * @param overrides - Dependencies that replace the default test services.
 * @returns Services, storage handles, and explicit cleanup.
 */
export function sessionFixture(overrides: Partial<SessionsDependencies> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sessions'));

  mkdirSync(join(root, 'history'));

  const database = openDatabase(join(root, 'data.sqlite'));
  const repository = createSessionsRepository(database.sqlite);
  const agents = createAgentsService({
    repository: createAgentsRepository(database),
  });
  const transcripts = createTranscripts({
    sessionRoot: join(root, 'history'),
    storageRoot: root,
  });
  const pi =
    overrides.pi ??
    createPi({
      executable: process.execPath,
      executableArgs: [resolve('tests/piFixture.mjs')],
      workingDirectory: root,
      environment: {
        ...process.env,
        FIXTURE_LOG: join(root, 'prompts.jsonl'),
        FIXTURE_CHILD: join(root, 'childPid'),
      },
      commandTimeoutMs: 500,
      shutdownGraceMs: 30,
    });
  const sessions = createSessions({
    repository,
    transcripts,
    pi,
    getAgent: (id) => agents.get(id),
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
    agents,
    sessions: {
      ...sessions,
      create: (options: CreateSessionOptions = {}) => {
        const agent = agents.create({
          name: options.name ?? `Bot ${agents.list({ includeArchived: true }).length + 1}`,
        });

        return sessions.createForAgent(agent.id, options);
      },
    },
    async close() {
      await Promise.all([sessions.close(), pi.close()]);
      database.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
