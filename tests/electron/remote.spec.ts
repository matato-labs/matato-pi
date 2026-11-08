import { expect, test, type ElectronApplication } from '@playwright/test';

import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openDatabase } from '../../src/storage/database.ts';
import { createDesktopConnectionsRepository } from '../../src/storage/desktopConnectionsRepository.ts';
import {
  connectionSettings,
  launchDesktop,
  saveConnection,
  selectWorkspace,
} from './desktopRemoteFixture.ts';
import { remoteFixture } from './remoteFixture.ts';

test('one main-page selector isolates servers and keeps connections and workers Local', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'piHybridDesktop'));
  const office = await remoteFixture(join(directory, 'office'), 'Office');
  const home = await remoteFixture(join(directory, 'home'), 'Home');
  const laptop = join(directory, 'laptop');
  let app: ElectronApplication | undefined;

  try {
    const running = await launchDesktop(laptop);
    app = running.app;
    const { page } = running;
    const localOrigin = new URL(page.url()).origin;
    await office.route(app.context());
    await home.route(app.context());
    await page.request.post(`${localOrigin}/api/ui/agents`, {
      data: { name: 'Local Agent', instructions: '' },
    });
    await connectionSettings(page);
    await saveConnection(page, 'Office', office.origin);
    await saveConnection(page, 'Home', home.origin);
    expect(app.windows()).toHaveLength(1);
    await page.getByRole('link', { name: 'Conversations', exact: true }).click();
    await selectWorkspace(page, 'Office');
    await page.waitForURL(`${office.origin}/**`);
    await expect(page.getByRole('link', { name: 'Office Agent', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Local Agent', exact: true })).toHaveCount(0);
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Run on Office');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByText('Fixture reply: Run on Office', { exact: true })).toBeVisible();
    expect(office.events()).toBeGreaterThan(0);
    expect(await page.evaluate(() => 'require' in window || 'process' in window)).toBe(false);
    const selector = await page.evaluate(() => window.desktop?.workspaces.state());
    expect(selector?.targets.map((target) => target.name)).toEqual(['Local', 'Office', 'Home']);
    expect(JSON.stringify(selector)).not.toContain('origin');
    expect(
      await page.evaluate(async () => {
        try {
          await window.desktop?.connections.list();
          return 'leaked';
        } catch {
          return 'denied';
        }
      }),
    ).toBe('denied');
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Desktop connections', exact: true })).toHaveCount(
      0,
    );
    await page.getByLabel('Timezone', { exact: true }).fill('UTC');
    await page.getByRole('button', { name: 'Save defaults', exact: true }).click();
    await expect(page.getByText('Project defaults saved', { exact: true })).toBeVisible();
    expect(office.backend.services.settings.get().timezone).toBe('UTC');
    const localSettings = (await (await fetch(`${localOrigin}/api/ui/settings`)).json()) as {
      configuration: { timezone: string };
    };
    expect(localSettings.configuration.timezone).toBe('Europe/Berlin');
    await page.getByRole('link', { name: 'Conversations', exact: true }).click();
    await selectWorkspace(page, 'Home');
    await page.waitForURL(`${home.origin}/**`);
    await expect(page.getByRole('link', { name: 'Home Agent', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Office Agent', exact: true })).toHaveCount(0);
    await selectWorkspace(page, 'Local');
    await page.waitForURL(`${localOrigin}/**`);
    await expect(page.getByRole('link', { name: 'Local Agent', exact: true })).toBeVisible();
    await selectWorkspace(page, 'Office');
    await page.waitForURL(`${office.origin}/**`);
    const userData = await app.evaluate(({ app }) => app.getPath('userData'));
    await app.close();
    app = undefined;
    const database = openDatabase(join(laptop, '.config', 'matato-pi-dev', 'matato-pi.sqlite3'));
    try {
      const saved = createDesktopConnectionsRepository(database).read();
      expect(saved.remotes).toHaveLength(2);
      expect(saved.activeId).toBe(saved.remotes.find((remote) => remote.name === 'Office')?.id);
    } finally {
      database.close();
    }
    expect((await readdir(userData)).includes('remoteConnections.json')).toBe(false);
    expect((await fetch(`${office.backend.url}/api/ui/agents`)).status).toBe(200);
    expect(office.backend.services.sessions.list()).toHaveLength(1);
  } finally {
    await app?.close();
    await home.close();
    await office.close();
    await rm(directory, { recursive: true, force: true });
  }
});
