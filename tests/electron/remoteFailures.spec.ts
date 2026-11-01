import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:https';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import tlsFixture from '../fixtures/remoteTls.json' with { type: 'json' };
import type { RemotePreferences } from '../../src/desktop/remoteContract.js';
import { desktopEnvironment } from './desktopEnvironment.js';

async function launch(directory: string) {
  const packaged = process.env.PI_BOT_ELECTRON_PATH;
  const app = await electron.launch({
    executablePath: packaged ?? (createRequire(import.meta.url)('electron') as string),
    args: packaged ? [] : [resolve('.')],
    env: await desktopEnvironment(directory),
  });
  try {
    await (await app.firstWindow()).waitForURL(/^http:\/\/127\.0\.0\.1:/);
    const opened = app.waitForEvent('window');
    await app.evaluate(({ Menu, dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
      const manage = Menu.getApplicationMenu()
        ?.items.find((item) => item.label === 'Remote')
        ?.submenu?.items.find((item) => item.label === 'Manage connections…');
      if (!manage) throw new Error('No Remote manager.');
      manage.click();
    });
    const manager = await opened;
    await manager.waitForURL(/^file:/);

    return { app, manager };
  } catch (error) {
    await app.close();
    throw error;
  }
}

async function failedConnection(running: Awaited<ReturnType<typeof launch>>, origin: string) {
  const { app, manager } = running;
  await manager.getByRole('textbox', { name: 'Name', exact: true }).fill('Unavailable');
  await manager.getByRole('textbox', { name: 'Server URL', exact: true }).fill(origin);
  await manager.getByRole('button', { name: 'Save connection', exact: true }).click();
  await manager.getByRole('button', { name: 'Connect to Unavailable', exact: true }).click();
  await expect(manager.getByRole('alert')).toContainText('Could not connect');
  const file = await app.evaluate(({ app }) => `${app.getPath('userData')}/remoteConnections.json`);
  expect((JSON.parse(await readFile(file, 'utf8')) as RemotePreferences).activeId).toBe('local');
  await expect(manager.getByRole('button', { name: 'Use Local', exact: true })).toBeEnabled();
}

test('proxy HTTP errors open recovery without persisting a false connection', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'piRemoteHttpFailure'));
  let app: ElectronApplication | undefined;
  try {
    const running = await launch(directory);
    app = running.app;
    await app.context().route('https://unavailable.example/**', (route) =>
      route.fulfill({
        status: 502,
        body: '<h1>Proxy unavailable</h1>',
        contentType: 'text/html',
      }),
    );
    await failedConnection(running, 'https://unavailable.example');
  } finally {
    await app?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('a second instance cannot reveal the previous workspace after a connection timeout', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'piRemoteTimeout'));
  let app: ElectronApplication | undefined;
  try {
    const running = await launch(directory);
    app = running.app;
    await app.context().route('https://slow.example/**', () => {});
    const { manager } = running;
    await manager.getByRole('textbox', { name: 'Name', exact: true }).fill('Slow');
    await manager
      .getByRole('textbox', { name: 'Server URL', exact: true })
      .fill('https://slow.example');
    await manager.getByRole('button', { name: 'Save connection', exact: true }).click();
    await manager.getByRole('button', { name: 'Connect to Slow', exact: true }).click();
    await expect(manager.getByRole('alert')).toContainText('Could not connect', {
      timeout: 30_000,
    });
    const state = await manager.evaluate(() => window.remoteManager?.state());
    expect(state).toMatchObject({ loadedId: null, pendingId: null });
    await app.evaluate(({ app }) => app.emit('second-instance', {}, [], ''));
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .filter((window) => !window.webContents.getURL().startsWith('file:'))
          .every((window) => !window.isVisible()),
      ),
    ).toBe(true);
    await expect(manager.getByRole('heading', { name: 'Remote', exact: true })).toBeVisible();
  } finally {
    await app?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('untrusted HTTPS certificates are rejected by the real desktop browser', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'piRemoteCertificate'));
  let requests = 0;
  const server = createServer(tlsFixture, (_request, response) => {
    requests++;
    response.end('<h1>Untrusted server</h1>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No TLS fixture address.');
  let app: ElectronApplication | undefined;
  try {
    const running = await launch(directory);
    app = running.app;
    await failedConnection(running, `https://127.0.0.1:${address.port}`);
    expect(requests).toBe(0);
  } finally {
    await app?.close();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await rm(directory, { recursive: true, force: true });
  }
});
