import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { _electron, expect, test } from '@playwright/test';

import { userBrowserPartition } from '../../src/shared/userBrowser.ts';
import { createEnvironment } from '../support/environment.ts';

const site = 'https://example.org/';

test('opens private tabs apart from bot settings and closes the sidebar with the last tab', async () => {
  const info = test.info();
  const root = await mkdtemp(join(tmpdir(), 'matato-user-browser-'));
  const environment = createEnvironment(root, process.env.PATH ?? '');
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;

  try {
    app = await _electron.launch({
      executablePath: resolve('node_modules/electron/dist/electron'),
      args: [resolve('dist/desktop/main.js'), `--user-data-dir=${join(root, 'profile')}`],
      env: Object.fromEntries(
        Object.entries(environment).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      ),
    });
    const page = await app.firstWindow();
    const bot = page.getByRole('button', { name: 'Bot details and automations' });
    const toggle = page.getByRole('button', { name: 'Browser sidebar', exact: true });
    const browser = page.getByRole('complementary', { name: 'Browser sidebar' });
    await expect(bot).toBeVisible();
    const seeded = await page.request.post(new URL('/api/ui/agents', page.url()).href, {
      data: { name: 'Atlas', instructions: 'Help organize useful reading material.' },
    });
    expect(seeded.ok()).toBe(true);
    await page.reload();
    await expect(page.getByRole('link', { name: 'Atlas', exact: true })).toBeVisible();
    if ((await bot.getAttribute('aria-expanded')) === 'true') await bot.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await page.screenshot({ path: info.outputPath('closed.png') });

    await toggle.click();
    await expect(browser).toBeVisible();
    await expect(browser.getByRole('button')).toHaveCount(1);
    await expect(browser.getByRole('heading')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('browser-only.png') });

    await app.evaluate(({ session }, partition) => {
      session
        .fromPartition(partition)
        .protocol.handle(
          'https',
          () =>
            new Response(
              '<!doctype html><title>Example Domain</title><h1>Example Domain</h1><p>Sample page opened in a user-owned tab.</p>',
              { headers: { 'content-type': 'text/html' } },
            ),
        );
    }, userBrowserPartition);
    await browser.getByRole('button', { name: 'Browser', exact: true }).click();
    const address = browser.getByRole('textbox', { name: 'Address' });
    await expect(address).toBeFocused();
    await address.fill(site);
    await address.press('Enter');
    await expect
      .poll(() =>
        app!.evaluate(({ webContents }, url) => {
          const guest = webContents
            .getAllWebContents()
            .find((contents) => contents.getURL() === url);
          return guest?.getTitle();
        }, site),
      )
      .toBe('Example Domain');
    const guest = await app.evaluate(({ webContents }, url) => {
      const contents = webContents
        .getAllWebContents()
        .find((candidate) => candidate.getURL() === url);
      return contents?.executeJavaScript('({desktop: typeof desktop, require: typeof require})');
    }, site);
    expect(guest).toEqual({ desktop: 'undefined', require: 'undefined' });

    await browser.getByRole('button', { name: 'New browser tab' }).click();
    await expect(address).toHaveValue('');
    await browser.getByRole('button', { name: 'Tab 1', exact: true }).click();
    await expect(address).toHaveValue(site);
    await page.screenshot({ path: info.outputPath('browser-tabs.png') });

    await browser.getByRole('button', { name: 'Tab 2', exact: true }).click();
    await address.fill(page.url());
    await address.press('Enter');
    await expect(browser.getByRole('alert')).toContainText('Could not open this page');
    await browser.getByRole('button', { name: 'Tab 1', exact: true }).click();

    await bot.click();
    await expect(browser).toBeHidden();
    await expect(page.getByRole('complementary', { name: 'Bot details' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('bot-details.png') });
    await toggle.click();
    await expect(address).toHaveValue(site);
    await browser.getByRole('button', { name: 'Close tab 2' }).click();
    await expect(browser).toBeVisible();
    await browser.getByRole('button', { name: 'Close tab 1' }).click();
    await expect(browser).toBeHidden();
    await expect(toggle).toBeFocused();
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  }
});
