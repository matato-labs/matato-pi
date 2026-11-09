import { _electron as electron, expect, test, type Page } from '@playwright/test';

import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { startApplication } from '../../src/server/bootstrap.ts';
import { createSecretStoreFixture } from '../secretStoreFixture.ts';
import { desktopEnvironment } from './desktopEnvironment.ts';

async function launch(directory: string) {
  const packaged = process.env.MATATO_PI_ELECTRON_PATH;
  const executablePath = packaged ?? (createRequire(import.meta.url)('electron') as string);
  const env = await desktopEnvironment(directory);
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
    .getByRole('navigation', { name: 'Bots', exact: true })
    .getByRole('link', { name: 'Create a bot', exact: true })
    .click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Desktop Agent');
  await page
    .getByRole('textbox', { name: 'Instructions', exact: true })
    .fill('Fixture-only desktop parity check.');
  await page.getByRole('button', { name: 'Save bot', exact: true }).click();

  await expect(
    page
      .getByRole('navigation', { name: 'Bots', exact: true })
      .getByRole('link', { name: 'Desktop Agent', exact: true }),
  ).toBeVisible();
}

async function converse(page: Page) {
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'New conversation', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New session', exact: true })).toHaveCount(0);

  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Desktop parity');
  await page.getByRole('button', { name: 'Send', exact: true }).click();

  await expect(page.getByText('Fixture reply: Desktop parity', { exact: true })).toBeVisible();

  await expect(page.getByRole('button', { name: 'Rename conversation', exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByRole('textbox', { name: 'Conversation name', exact: true })).toHaveCount(
    0,
  );
  await expect(page.locator('#chat-header h1')).toHaveClass('sr-only');

  expect(
    (
      await page.request.post(
        new URL(`/api/ui${new URL(page.url()).pathname}/stop`, page.url()).href,
      )
    ).ok(),
  ).toBe(true);
  await page.reload();

  await expect(page.getByRole('button', { name: 'Resume', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
}

test('packaged sandboxed desktop retains agent conversations across restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'piDesktop'));
  let running: Awaited<ReturnType<typeof launch>> | undefined;

  try {
    running = await launch(directory);

    const { app, page } = running;

    await sandbox(page);
    await expect(page).toHaveTitle(/Matato Pi/);
    await expect(page.getByRole('heading', { name: 'Matato Pi', exact: true })).toHaveClass(
      'sr-only',
    );
    await expect(
      page.getByRole('heading', { name: 'Create your first bot', exact: true }),
    ).toBeVisible();
    await createAgent(page);
    await converse(page);

    const sessionUrl = page.url();

    await page
      .getByRole('navigation', { name: 'Bots', exact: true })
      .getByRole('link', { name: 'Desktop Agent', exact: true })
      .click();

    await expect(page).toHaveURL(sessionUrl);
    await expect(
      page
        .getByRole('navigation', { name: 'Bots' })
        .getByRole('link', { name: 'Desktop Agent', exact: true }),
    ).toHaveCount(1);

    await app.close();
    running = undefined;
    running = await launch(directory);
    await running.page.goto(new URL(new URL(sessionUrl).pathname, running.page.url()).href);

    await expect(
      running.page.getByText('Fixture reply: Desktop parity', { exact: true }),
    ).toBeVisible();

    await running.page.getByRole('textbox', { name: 'Message', exact: true }).fill('After restart');
    await running.page.getByRole('button', { name: 'Send', exact: true }).click();

    await expect(
      running.page.getByText('Fixture reply: After restart', { exact: true }),
    ).toBeVisible();

    await running.page.screenshot({ path: test.info().outputPath('desktop.png') });
  } finally {
    await running?.app.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('desktop and web share the default data location and reject concurrent owners', async () => {
  const home = await mkdtemp(join(tmpdir(), 'piDefaultHome'));
  const options = {
    dataDirectory: join(home, '.config', 'matato-pi-dev'),
    sessionDirectory: join(home, 'sessions'),
    port: 0,
    startWorkers: false,
    telemetryEndpoint: '',
    secretStore: createSecretStoreFixture(),
  };
  let desktop: Awaited<ReturnType<typeof launch>> | undefined;

  try {
    const web = await startApplication(options);

    web.services.agents.create({ name: 'Adopted workspace' });
    await web.close();
    desktop = await launch(home);

    await expect(
      desktop.page
        .getByRole('navigation', { name: 'Bots', exact: true })
        .getByRole('link', { name: 'Adopted workspace', exact: true }),
    ).toBeVisible();
    await expect(startApplication(options)).rejects.toThrow('Lock file is already being held');
  } finally {
    await desktop?.app.close();
    await rm(home, { recursive: true, force: true });
  }
});
