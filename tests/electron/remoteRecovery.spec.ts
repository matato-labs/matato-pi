import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { startApplication } from '../../src/server/bootstrap.js';
import type { RemotePreferences } from '../../src/desktop/remoteContract.js';
import { desktopEnvironment } from './desktopEnvironment.js';

async function launch(directory: string) {
  const packaged = process.env.PI_BOT_ELECTRON_PATH;
  const executablePath = packaged ?? (createRequire(import.meta.url)('electron') as string);

  return electron.launch({
    executablePath,
    args: packaged ? [] : [resolve('.')],
    env: await desktopEnvironment(directory),
  });
}

async function closedPort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No fixture port.');
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );

  return address.port;
}

test('offline remote startup keeps the manager available without starting Local', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'piRemoteRecovery'));
  let app: ElectronApplication | undefined;

  try {
    app = await launch(directory);
    await (await app.firstWindow()).waitForURL(/^http:\/\/127\.0\.0\.1:/);
    const file = await app.evaluate(
      ({ app }) => `${app.getPath('userData')}/remoteConnections.json`,
    );
    await app.close();
    app = undefined;
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        activeId: 'offline',
        remotes: [
          { id: 'offline', name: 'Offline', origin: `https://127.0.0.1:${await closedPort()}` },
        ],
      }),
    );
    app = await launch(directory);
    const running = app;
    await expect
      .poll(() => running.windows().find((page) => page.url().startsWith('file:')))
      .toBeTruthy();
    const manager = running.windows().find((page) => page.url().startsWith('file:'))!;
    await expect(manager.getByRole('alert')).toContainText('Could not connect');
    await expect(manager.getByText('Offline', { exact: true })).toBeVisible();
    await manager.getByRole('textbox', { name: 'Name', exact: true }).fill('Replacement');
    await manager
      .getByRole('textbox', { name: 'Server URL', exact: true })
      .fill('https://replacement.example');
    await manager.getByRole('button', { name: 'Save connection', exact: true }).click();
    await expect(
      manager.getByRole('status').filter({ hasText: 'Connection saved.' }),
    ).toBeVisible();
    await expect(manager.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('');
    await expect(manager.getByRole('textbox', { name: 'Server URL', exact: true })).toHaveValue('');
    await expect(manager.getByRole('alert')).toContainText('Could not connect');
    await manager.getByRole('button', { name: 'Delete Replacement', exact: true }).click();
    await expect(
      manager.getByRole('status').filter({ hasText: 'Connection deleted.' }),
    ).toBeVisible();
    // Acquiring the same database proves remote startup did not acquire Local's lock or workers.
    const backend = await startApplication({
      dataDirectory: join(directory, '.config', 'pi-bot-dev'),
      sessionDirectory: join(directory, '.config', 'pi-bot-dev', 'sessions'),
      port: 0,
      startWorkers: false,
      encryptionKey: '',
      telemetryEndpoint: '',
    });
    await backend.close();
    expect((JSON.parse(await readFile(file, 'utf8')) as RemotePreferences).activeId).toBe(
      'offline',
    );
    await manager.getByRole('button', { name: 'Use Local', exact: true }).click();
    await expect(manager.getByText(/Execution: Local/)).toBeVisible();
    expect(running.windows().some((page) => page.url().startsWith('http://127.0.0.1:'))).toBe(true);
  } finally {
    await app?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
