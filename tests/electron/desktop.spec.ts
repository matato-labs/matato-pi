import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startApplication } from '../../src/server/bootstrap.js';

async function launch(directory: string, defaultLocation = false) {
  const packaged = process.env.PI_BOT_ELECTRON_PATH;
  const executablePath = packaged ?? (createRequire(import.meta.url)('electron') as string);
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  const env: Record<string, string> = {
    ...inherited,
    HOME: directory,
    XDG_CONFIG_HOME: join(directory, 'config'),
    XDG_CACHE_HOME: join(directory, 'cache'),
    PORT: '0',
    PI_BOT_CONFIG: directory,
    PI_CODING_AGENT_SESSION_DIR: join(directory, 'sessions'),
    PI_BOT_EXECUTABLE: resolve('tests/fixtures/piRpc.mjs'),
    PI_BOT_SECRETS_KEY: '',
    OTEL_ENDPOINT: '',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  if (defaultLocation) {
    env.HOME = directory;
    delete env.PI_BOT_CONFIG;
  }
  const app = await electron.launch({ executablePath, args: packaged ? [] : [resolve('.')], env });
  try {
    const page = await app.firstWindow();
    await page.waitForURL(/^http:\/\/127\.0\.0\.1:/);
    return { app, page };
  } catch (error) {
    await app.close();
    throw error;
  }
}

async function sandbox(page: Page) {
  const isolation = await page.evaluate(() => window.desktop);
  expect(isolation).toMatchObject({ sandboxed: true, contextIsolated: true });
  expect(await page.evaluate(() => 'require' in window || 'process' in window)).toBe(false);
  expect(await page.evaluate(() => 'desktop' in window)).toBe(true);
}

async function createAgent(page: Page) {
  await page
    .getByRole('navigation', { name: 'Agents', exact: true })
    .getByRole('link', { name: 'Create agent', exact: true })
    .click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Desktop Agent');
  await page
    .getByRole('textbox', { name: 'Instructions', exact: true })
    .fill('Fixture-only desktop parity check.');
  await page.getByRole('button', { name: 'Save agent', exact: true }).click();
  await expect(
    page
      .getByRole('navigation', { name: 'Agents', exact: true })
      .getByRole('link', { name: 'Desktop Agent', exact: true }),
  ).toBeVisible();
}

async function converse(page: Page) {
  await page.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New conversation', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New session', exact: true })).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Desktop parity');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Fixture reply: Desktop parity', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Rename conversation', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Conversation name', exact: true })
    .fill('Retained desktop conversation');
  await page.getByRole('button', { name: 'Save name', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Retained desktop conversation', exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Resume', exact: true })).toBeVisible();
}

test('packaged sandboxed desktop retains agent conversations across restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'piDesktop'));
  let running: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    running = await launch(directory);
    const { app, page } = running;
    await sandbox(page);
    await createAgent(page);
    await converse(page);
    const sessionUrl = page.url();
    await page
      .getByRole('navigation', { name: 'Agents', exact: true })
      .getByRole('link', { name: 'Desktop Agent', exact: true })
      .click();
    await expect(page).toHaveURL(sessionUrl);
    await expect(page.locator('#conversations .conversationLink')).toHaveCount(1);
    await app.close();
    running = undefined;
    running = await launch(directory);
    await running.page.goto(new URL(new URL(sessionUrl).pathname, running.page.url()).href);
    await expect(
      running.page.getByText('Fixture reply: Desktop parity', { exact: true }),
    ).toBeVisible();
    await running.page.getByRole('button', { name: 'Resume', exact: true }).click();
    await expect(running.page.getByRole('combobox', { name: 'Model', exact: true })).toBeVisible();
    await running.page.screenshot({ path: test.info().outputPath('desktop.png') });
  } finally {
    await running?.app.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('desktop and web share the default data location and reject concurrent owners', async () => {
  const home = await mkdtemp(join(tmpdir(), 'piDefaultHome'));
  const options = {
    dataDirectory: join(home, '.config', 'pi-bot'),
    sessionDirectory: join(home, 'sessions'),
    port: 0,
    startWorkers: false,
    telemetryEndpoint: '',
    encryptionKey: '',
  };
  let desktop: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    const web = await startApplication(options);
    web.services.agents.create({ name: 'Adopted workspace' });
    await web.close();
    desktop = await launch(home, true);
    await expect(
      desktop.page
        .getByRole('navigation', { name: 'Agents', exact: true })
        .getByRole('link', { name: 'Adopted workspace', exact: true }),
    ).toBeVisible();
    await expect(startApplication(options)).rejects.toThrow('Lock file is already being held');
  } finally {
    await desktop?.app.close();
    await rm(home, { recursive: true, force: true });
  }
});
