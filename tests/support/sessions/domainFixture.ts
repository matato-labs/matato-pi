import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { test as base } from 'vitest';

import { createAgentsService } from '../../../src/domain/agents/index.ts';
import { createSessions } from '../../../src/domain/sessions/index.ts';
import { createPi } from '../../../src/pi/index.ts';
import { sessionAgent } from '../../../src/server/adapters.ts';
import { openDatabase } from '../../../src/storage/database.ts';
import { createRepositories } from '../../../src/storage/repositories.ts';
import { createTranscripts } from '../../../src/storage/transcripts.ts';
import { createEnvironment } from '../environment.ts';
import { createMockPi } from '../pi/mockPi.ts';

function createDomainFixture() {
  const root = mkdtempSync(join(tmpdir(), 'matato-sessions-'));
  const database = openDatabase(join(root, 'sessions.sqlite3'));
  const repositories = createRepositories(database);
  const mock = createMockPi(root);
  const pi = createPi({ workingDirectory: root, environment: createEnvironment(root, mock.path) });
  const agents = createAgentsService({ repository: repositories.agents });
  const sessions = createSessions({
    repository: repositories.sessions,
    transcripts: createTranscripts({ sessionRoot: join(root, 'sessions'), storageRoot: root }),
    pi,
    getAgent: (id) => sessionAgent(agents, id),
    resolveSettings: () => ({ model: null, thinkingLevel: 'off' }),
  });

  return {
    agents,
    sessions,
    mock,
    async close() {
      await sessions.close();
      await pi.close();
      if (mock.runningPids().length)
        throw new Error(`Session worker termination unconfirmed; retained fixture at ${root}`);
      database.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

type SessionDomainFixture = ReturnType<typeof createDomainFixture>;

export const test = base.extend<{ domain: SessionDomainFixture }>({
  domain: async ({ task: _task }, use) => {
    const domain = createDomainFixture();
    try {
      await use(domain);
    } finally {
      await domain.close();
    }
  },
});
