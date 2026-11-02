import { resolve, join } from 'node:path';

import { startApplication } from '../../src/server/bootstrap.js';
import { createPi } from '../../src/pi/index.js';

/** Start the real HTTP application with an isolated database and deterministic Pi process. */
export function startGroupApplication(directory: string, port = 0) {
  return startApplication({
    port,
    dataDirectory: directory,
    sessionDirectory: join(directory, 'sessions'),
    uiDirectory: resolve('dist/ui'),
    telemetryEndpoint: '',
    encryptionKey: Buffer.alloc(32, 7).toString('base64'),
    pi: createPi({
      executable: process.execPath,
      executableArgs: [resolve('tests/fixtures/piRpc.mjs')],
      workingDirectory: directory,
      environment: { ...process.env, PI_BOT_GROUP_FIXTURE: '1' },
    }),
  });
}
