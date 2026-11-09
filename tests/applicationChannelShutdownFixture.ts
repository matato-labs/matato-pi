import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach } from 'vitest';

import { startApplication } from '../src/server/bootstrap.ts';
import type { ChannelProvider } from '../src/channel/index.ts';
import { controlledShutdownPi } from './applicationShutdownFixture.ts';
import { createSecretStoreFixture } from './secretStoreFixture.ts';

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

/**
 * Starts an isolated application with a controlled channel provider.
 * @param provider - Provider used for both channel platforms.
 * @param restore - Callback run before automatic application cleanup.
 * @returns The application and reusable startup options.
 */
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
    secretStore: createSecretStoreFixture(),
    pi: controlledShutdownPi().pi,
    providers: { telegram: provider, discord: provider },
  };
  const app = await startApplication(options);

  cleanup.push(async () => {
    restore();
    await app.close();
  });

  return { app, options };
}

/**
 * Starts another application owner and registers automatic cleanup.
 * @param options - Startup options for the shared storage directory.
 * @returns The next application; startup rejects if ownership remains locked.
 */
export async function assertNextOwner(options: Parameters<typeof startApplication>[0]) {
  const next = await startApplication(options);

  cleanup.push(next.close);

  return next;
}
