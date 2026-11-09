import { expect, test, type ElectronApplication } from '@playwright/test';

import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startApplication } from '../../src/server/bootstrap.ts';
import { createSecretStoreFixture } from '../secretStoreFixture.ts';
import { launchDesktop, saveConnection } from './desktopRemoteFixture.ts';

async function closedPort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No fixture port');
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return address.port;
}

test('offline saved remote startup always owns Local and recovers in its normal settings page', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'piRemoteRecovery'));
  const dataDirectory = join(directory, '.config', 'matato-pi-dev');
  const options = {
    dataDirectory,
    sessionDirectory: join(dataDirectory, 'sessions'),
    port: 0,
    startWorkers: false,
    secretStore: createSecretStoreFixture(),
    telemetryEndpoint: '',
  };
  let app: ElectronApplication | undefined;
  try {
    const seed = await startApplication(options);
    try {
      seed.services.agents.create({ name: 'Retained Local Agent' });
      const registry = seed.services.desktopConnections;
      const entry = (
        await registry.save({ name: 'Offline', origin: `https://127.0.0.1:${await closedPort()}` })
      ).remotes[0]!;
      await registry.select(entry.id);
    } finally {
      await seed.close();
    }
    const running = await launchDesktop(directory);
    app = running.app;
    const { page } = running;
    await expect(
      page.getByRole('heading', { name: 'Desktop connections', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Edit Offline', exact: true })).toBeVisible();
    expect(await page.evaluate(() => window.desktop?.workspaces.state())).toMatchObject({
      loadedId: 'local',
      local: true,
      error: expect.stringContaining('Could not connect'),
    });
    await expect(startApplication(options)).rejects.toThrow('Lock file is already being held');
    await saveConnection(page, 'Replacement', 'https://replacement.example');
    await page.getByRole('button', { name: 'Delete Replacement', exact: true }).click();
    await page.getByRole('button', { name: 'Confirm delete Replacement', exact: true }).click();
    await expect(page.getByText('Connection deleted', { exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Conversations', exact: true }).click();
    await expect(
      page.getByRole('link', { name: 'Retained Local Agent', exact: true }),
    ).toBeVisible();
    expect(app.windows()).toHaveLength(1);
    await app.close();
    app = undefined;
    const reopened = await startApplication(options);
    await reopened.close();
  } finally {
    await app?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
