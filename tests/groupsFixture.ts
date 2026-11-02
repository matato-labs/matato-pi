import { resolve } from 'node:path';

import { expect, vi } from 'vitest';

import { createGroups, type GroupsDependencies } from '../src/domain/groups/index.js';
import { createPi } from '../src/pi/index.js';
import { createGroupsRepository } from '../src/storage/groupsRepository.js';
import { sessionFixture } from './sessionsFixture.js';

export function groupsFixture(overrides: Partial<GroupsDependencies> = {}) {
  const fixture = sessionFixture({
    pi: createPi({
      executable: process.execPath,
      executableArgs: [resolve('tests/groupsPiFixture.mjs')],
      workingDirectory: process.cwd(),
      commandTimeoutMs: 1000,
      shutdownGraceMs: 30,
    }),
  });
  const repository = createGroupsRepository(fixture.database);
  const errors: Array<Error> = [];
  const dependencies: GroupsDependencies = {
    repository,
    agents: fixture.agents,
    sessions: fixture.sessions,
    onError: (error) => errors.push(error),
    scanIntervalMs: 5,
    ...overrides,
  };
  let groups = createGroups(dependencies);
  const first = fixture.agents.create({ name: 'First' });
  const second = fixture.agents.create({ name: 'Second' });
  const group = groups.create({ name: 'Test group', agent_ids: [first.id, second.id] });

  fixture.sessions.start();

  return {
    ...fixture,
    repository,
    sessionRepository: fixture.repository,
    errors,
    first,
    second,
    group,
    get groups() {
      return groups;
    },
    async restart(changes: Partial<GroupsDependencies> = {}) {
      await groups.stop();
      groups = createGroups({ ...dependencies, ...changes });

      return groups;
    },
    async waitForJobs(statuses: Array<string>) {
      await vi.waitFor(
        () => expect(groups.get(group.id).jobs.map((job) => job.status)).toEqual(statuses),
        {
          timeout: 5000,
          interval: 10,
        },
      );
    },
    async close() {
      await groups.stop();
      await fixture.close();
    },
  };
}
