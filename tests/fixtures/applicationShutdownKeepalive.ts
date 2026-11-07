import { join } from 'node:path';

import { startApplication } from '../../src/server/bootstrap.ts';
import { controlledShutdownPi } from '../applicationShutdownFixture.ts';

const directory = process.argv[2];

if (!directory) throw new Error('Fixture data directory required');

const { pi, control } = controlledShutdownPi();
const backend = await startApplication({
  dataDirectory: directory,
  sessionDirectory: join(directory, 'sessions'),
  uiDirectory: directory,
  port: 0,
  startWorkers: false,
  telemetryEndpoint: '',
  pi,
});

await backend.services.sessions.createForAgent(
  backend.services.agents.create({ name: 'Keepalive fixture' }).id,
);
control.failStop = true;
await backend.close().then(
  () => {
    throw new Error('Expected cleanup failure');
  },
  () => {
    if (control.live.size !== 1) throw new Error('Fixture Pi ownership lost');
    if (!backend.services.database.sqlite.open)
      throw new Error('SQLite closed before confirmed cleanup');
  },
);
process.on('message', () => {
  control.failStop = false;
  void backend.close().then(() => process.send?.('recovered'));
});
// Neither IPC nor this probe keeps Node alive: only the failed-cleanup ownership guard may do so.
process.channel?.unref();
setTimeout(() => process.send?.('retained'), 100).unref();
