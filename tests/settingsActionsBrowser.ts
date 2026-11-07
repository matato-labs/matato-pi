import { chromium, expect, type Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import type { DesktopBridge } from '../src/shared/desktop.ts';
import { themeBrowserFixture } from './themeBrowserFixture.ts';

const backend = await themeBrowserFixture();
const browser = await chromium.launch({ executablePath: '/usr/bin/brave', headless: true });
const errors: Array<string> = [];
const screenshots: Array<string> = [];

async function capture(page: Page, name: string, mobile: boolean, theme: string) {
  const picker = page.getByRole('combobox', { name: 'Theme', exact: true });
  await expect(picker).toHaveCount(name === 'general' ? 1 : 0);
  if (name === 'general') await expect(picker).toHaveValue(theme);
  await expect(
    page.locator('header').getByRole('combobox', { name: 'Theme', exact: true }),
  ).toHaveCount(0);
  for (const button of await page.locator('main button').all()) {
    const label = await button.getAttribute('aria-label');
    expect(label).toBeTruthy();
    await expect(button).toHaveAttribute('title', label!);
    await expect(button).toHaveText('');
    await expect(button.locator('svg')).toHaveAttribute('width', '12');
    await expect(button.locator('svg')).toHaveAttribute('aria-hidden', 'true');
    await expect(button).toHaveCSS('width', mobile ? '44px' : '32px');
    await expect(button).toHaveCSS('height', mobile ? '44px' : '32px');
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const path = resolve(
    `.impeccable/review/pr41-${theme}-${mobile ? 'mobile' : 'desktop'}-settings-${name}.png`,
  );
  await page.screenshot({ path, fullPage: true });
  screenshots.push(path);
}

async function settingsSurfaces(page: Page, mobile: boolean, theme: string) {
  await page.goto(`${backend.url}/settings`);
  await expect(page.getByRole('button', { name: 'Save defaults', exact: true })).toBeVisible();
  await expect(page.locator('#models-loading')).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Theme', exact: true }).selectOption(theme);
  expect(await page.evaluate(() => localStorage.getItem('matato-pi-theme'))).toBe(theme);
  await capture(page, 'general', mobile, theme);
  await page.getByRole('textbox', { name: 'Timezone', exact: true }).fill('Europe/Berlin');
  await page.getByRole('button', { name: 'Save defaults', exact: true }).click();
  await expect(page.getByText('Project defaults saved', { exact: true })).toBeVisible();

  await page.goto(`${backend.url}/settings?section=secrets`);
  await expect(
    page.getByRole('button', { name: 'Delete service.apiKey', exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Delete service.apiKey', exact: true }).click();
  await expect(page.getByText('Delete permanently?', { exact: true })).toBeVisible();
  await capture(page, 'secrets', mobile, theme);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();

  await page.goto(`${backend.url}/settings/channels`);
  await expect(page.getByRole('heading', { name: 'Telegram', exact: true })).toBeVisible();
  await capture(page, 'channels', mobile, theme);

  await page.goto(`${backend.url}/dashboard`);
  await expect(page.getByText('Pi runtimes', { exact: true })).toBeVisible();
  await page.getByRole('checkbox', { name: 'Live updates every 5 seconds', exact: true }).uncheck();
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await capture(page, 'diagnostics', mobile, theme);

  await page.goto(`${backend.url}/settings?section=connections`);
  await expect(
    page.getByRole('button', { name: 'Edit Office fixture', exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Edit Office fixture', exact: true }).click();
  await page.getByRole('button', { name: 'Delete Office fixture', exact: true }).click();
  await expect(page.getByText('Delete connection?', { exact: true })).toBeVisible();
  await capture(page, 'connections', mobile, theme);
}

try {
  backend.services.settings.putSecret({ key: 'service.apiKey', value: 'synthetic-fixture-only' });
  for (const mobile of [false, true]) {
    const context = await browser.newContext({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 1100 },
      hasTouch: mobile,
      isMobile: mobile,
    });
    // Screenshot-only desktop bridge; production IPC and user connection records are not used.
    await context.addInitScript(() => {
      const preferences = {
        activeId: 'local',
        remotes: [
          { id: 'office-fixture', name: 'Office fixture', origin: 'https://office.example' },
        ],
      };
      const desktop: DesktopBridge = {
        platform: 'linux',
        sandboxed: true,
        contextIsolated: true,
        workspaces: {
          async state() {
            return {
              targets: [{ id: 'local', name: 'Local' }, ...preferences.remotes],
              loadedId: 'local',
              pendingId: null,
              local: true,
              error: null,
            };
          },
          async connect() {
            throw new Error('Screenshot fixture must not switch workspace');
          },
        },
        connections: {
          async list() {
            return preferences;
          },
          async save() {
            return preferences;
          },
          async remove() {
            return preferences;
          },
        },
      };
      Object.defineProperty(window, 'desktop', { value: desktop });
    });
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('response', (response) => {
      if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
    });
    for (const theme of ['light', 'dark']) {
      await page.goto(backend.url);
      await page.evaluate((value) => localStorage.setItem('matato-pi-theme', value), theme);
      await settingsSurfaces(page, mobile, theme);
    }
    await context.close();
  }
  expect(errors).toEqual([]);
} finally {
  await browser.close();
  await backend.close();
  await writeFile(
    resolve('.impeccable/review/pr41-settings-browser-results.json'),
    JSON.stringify(
      { screenshots, errors, remoteConnections: 'Screenshot-only desktop bridge fixture' },
      null,
      2,
    ),
  );
}
