import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import type { RemotePreferences } from '../../src/desktop/remoteContract.js';
import { desktopEnvironment } from './desktopEnvironment.js';
import { remoteFixture } from './remoteFixture.js';

async function launch(directory: string) {
  const packaged = process.env.PI_BOT_ELECTRON_PATH;
  const executablePath = packaged ?? (createRequire(import.meta.url)('electron') as string);

  return electron.launch({
    executablePath,
    args: packaged ? [] : [resolve('.')],
    env: await desktopEnvironment(directory),
  });
}

async function openManager(app: ElectronApplication) {
  const opened = app.waitForEvent('window');
  await app.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu()?.items.find((entry) => entry.label === 'Remote');
    const manage = item?.submenu?.items.find((entry) => entry.label === 'Manage connections…');
    if (!manage) throw new Error('Remote manager menu is missing.');
    manage.click();
  });
  const manager = await opened;
  await manager.waitForURL(/^file:/);
  await expect(manager.getByRole('heading', { name: 'Remote', exact: true })).toBeVisible();

  return manager;
}

test('desktop switches independent backends, retains Local, and keeps remote work server-owned', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'piHybridDesktop'));
  const office = await remoteFixture(join(directory, 'office'), 'Office');
  const home = await remoteFixture(join(directory, 'home'), 'Home');
  let app: ElectronApplication | undefined;

  try {
    app = await launch(join(directory, 'laptop'));
    const page = await app.firstWindow();
    await page.waitForURL(/^http:\/\/127\.0\.0\.1:/);
    const localOrigin = new URL(page.url()).origin;
    await office.route(app.context());
    await home.route(app.context());
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    });
    const manager = await openManager(app);
    for (const remote of [
      { name: 'Office', origin: office.origin },
      { name: 'Home', origin: home.origin },
    ]) {
      await manager.getByRole('textbox', { name: 'Name', exact: true }).fill(remote.name);
      await manager.getByRole('textbox', { name: 'Server URL', exact: true }).fill(remote.origin);
      await manager.getByRole('button', { name: 'Save connection', exact: true }).click();
      await expect(
        manager.getByRole('button', { name: `Connect to ${remote.name}`, exact: true }),
      ).toBeVisible();
    }
    await expect(page).toHaveURL(new RegExp(`^${localOrigin}`));
    await manager.getByRole('button', { name: 'Connect to Office', exact: true }).click();
    await page.waitForURL(`${office.origin}/**`);
    await expect(page.getByRole('link', { name: 'Office Agent', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Home Agent', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Resume', exact: true }).click();
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Run on Office');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByText('Fixture reply: Run on Office', { exact: true })).toBeVisible();
    expect(office.events()).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.remoteManager)).toBeUndefined();
    expect(await page.evaluate(() => 'require' in window || 'process' in window)).toBe(false);
    await manager.getByRole('button', { name: 'Connect to Home', exact: true }).click();
    await page.waitForURL(`${home.origin}/**`);
    await expect(page.getByRole('link', { name: 'Home Agent', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Office Agent', exact: true })).toHaveCount(0);
    await manager.getByRole('button', { name: 'Use Local', exact: true }).click();
    await page.waitForURL(`${localOrigin}/**`);
    await expect(manager.getByText(/Execution: Local/)).toBeVisible();
    await manager.getByRole('button', { name: 'Connect to Office', exact: true }).click();
    await page.waitForURL(`${office.origin}/**`);
    const file = await app.evaluate(
      ({ app }) => `${app.getPath('userData')}/remoteConnections.json`,
    );
    await expect
      .poll(async () => (JSON.parse(await readFile(file, 'utf8')) as RemotePreferences).activeId)
      .not.toBe('local');
    expect((JSON.parse(await readFile(file, 'utf8')) as RemotePreferences).remotes).toHaveLength(2);
    await app.close();
    app = undefined;
    expect((await fetch(`${office.backend.url}/api/ui/agents`)).status).toBe(200);
    expect(office.backend.services.sessions.list()).toHaveLength(1);
  } finally {
    await app?.close();
    await home.close();
    await office.close();
    await rm(directory, { recursive: true, force: true });
  }
});
