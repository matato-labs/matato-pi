import { mkdtempSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';

import { createPi } from '../src/pi/index.js';
import { createApplication } from '../src/server/bootstrap.js';

// UI transport only: the existing Pi fixture never calls an LLM or memory tools.
const generated = resolve('experiments/memory/generated');
mkdirSync(generated, { recursive: true });
const root = mkdtempSync(join(generated, 'memoryBrowser-'));
const data = join(root, 'application');
const home = join(root, 'home');
mkdirSync(data);
mkdirSync(home);
let running: Awaited<ReturnType<ReturnType<typeof createApplication>['start']>> | undefined;

function application() {
  if (!running) throw new Error('Browser fixture application is not ready');
  return running;
}

const pi = createPi({
  executable: process.execPath,
  executableArgs: [resolve('tests/piFixture.mjs')],
  workingDirectory: data,
  environment: { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(home, '.config') },
  baseUrl: () => running?.url ?? '',
  bridge: {
    issue: (...args) => application().services.bridge.issue(...args),
    revoke: (...args) => application().services.bridge.revoke(...args),
    updateGeneration: (...args) => application().services.bridge.updateGeneration(...args),
  },
});
const owner = createApplication({
  port: Number(process.env.PORT ?? 43828),
  dataDirectory: data,
  sessionDirectory: join(root, 'sessions'),
  uiDirectory: resolve('dist/ui'),
  startWorkers: false,
  telemetryEndpoint: '',
  pi,
});
running = await owner.start();
running.services.sessions.start();
console.log(`Memory browser fixture: ${running.url}; synthetic data: ${root}`);
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(
    signal,
    () =>
      void owner.close().catch((error: Error) => {
        console.error(error);
        process.exitCode = 1;
      }),
  );
