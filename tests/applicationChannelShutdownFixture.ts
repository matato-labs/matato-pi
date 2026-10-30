import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { startApplication } from '../src/server/bootstrap.js';
import type { ChannelProvider } from '../src/channel/index.js';
import { controlledShutdownPi } from './applicationShutdownFixture.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
export async function channelApplication(provider: ChannelProvider, restore = () => {}) {
  const directory = mkdtempSync(join(tmpdir(), 'applicationChannelShutdown'));
  writeFileSync(join(directory, 'index.html'), '<html><body>Fixture UI</body></html>');
  cleanup.push(async () => rmSync(directory, { recursive: true, force: true }));
  const options = {
    dataDirectory: directory,
    sessionDirectory: join(directory, 'sessions'),
    uiDirectory: directory,
    port: 0,
    startWorkers: false,
    telemetryEndpoint: '',
    encryptionKey: Buffer.alloc(32, 7).toString('base64'),
    pi: controlledShutdownPi().pi,
    providers: { telegram: provider, discord: provider },
  };
  const app = await startApplication(options);
  cleanup.push(async () => {
    restore();
    await app.close();
  });
  return { app, options, marker: join(directory, 'shutdownQuarantine.json') };
}
export async function assertNextOwner(options: Parameters<typeof startApplication>[0]) {
  const next = await startApplication(options);
  cleanup.push(next.close);
  return next;
}
