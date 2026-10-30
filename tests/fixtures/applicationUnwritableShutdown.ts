import { existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { startApplication } from '../../src/server/bootstrap.js';
import { controlledShutdownPi } from '../applicationShutdownFixture.js';

const directory = process.argv[2];
if (!directory) throw new Error('Fixture data directory required');
const moved = `${directory}Moved`;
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
await backend.services.sessions.createGeneral();
renameSync(directory, moved);
control.failStop = true;
await backend.close().then(
  () => {
    throw new Error('Expected cleanup failure');
  },
  () => {
    if (existsSync(join(directory, 'shutdownQuarantine.json'))) throw new Error('Marker unexpectedly persisted');
  },
);
process.on('message', () => {
  renameSync(moved, directory);
  control.failStop = false;
  void backend.close().then(() => process.send?.('recovered'));
});
// Neither IPC nor this probe keeps Node alive: only the failed-cleanup ownership guard may do so.
process.channel?.unref();
setTimeout(() => process.send?.('retainedWithoutMarker'), 100).unref();
