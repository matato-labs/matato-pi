import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startGroupApplication } from './groupApplication.js';

const directory = await mkdtemp(join(tmpdir(), 'piGroupsSmoke'));
const backend = await startGroupApplication(directory, Number(process.env.PORT ?? 4317));

backend.services.agents.create({ name: 'Planner', instructions: 'Plan the requested work.' });
backend.services.agents.create({ name: 'Reviewer', instructions: 'Review the requested work.' });

let closing: Promise<void> | undefined;

function shutdown() {
  closing ??= backend.close().then(() => rm(directory, { recursive: true, force: true }));
  void closing.catch((error: Error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
console.info(`Group smoke server: ${backend.url}`);
