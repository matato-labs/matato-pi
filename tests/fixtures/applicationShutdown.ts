import { join } from 'node:path';
import { startApplication } from '../../src/server/bootstrap.js';
import { controlledShutdownPi } from '../applicationShutdownFixture.js';

// Keep the fixture parent alive until the test kills it, independently of application handles.
process.on('message', () => process.send?.('alive'));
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
await backend.services.sessions.createGeneral();
control.failStop = true;
try {
  await backend.close();
  throw new Error('Expected cleanup failure');
} catch {
  if (control.live.size !== 1) throw new Error('Fixture Pi ownership lost');
  process.send?.('cleanupFailed');
}
