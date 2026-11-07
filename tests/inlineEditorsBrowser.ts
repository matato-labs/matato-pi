import { chromium, expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { themeBrowserFixture } from './themeBrowserFixture.ts';

const backend = await themeBrowserFixture();
const browser = await chromium.launch({ executablePath: '/usr/bin/brave', headless: true });
const errors: Array<string> = [];
const screenshots: Array<string> = [];

try {
  const page = await browser.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => {
    if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
  });
  for (const mobile of [false, true]) {
    await page.setViewportSize(
      mobile ? { width: 390, height: 844 } : { width: 1440, height: 1100 },
    );
    for (const theme of ['light', 'dark']) {
      await page.goto(backend.sessionUrl);
      await page.evaluate((value) => localStorage.setItem('matato-pi-theme', value), theme);
      await page.reload();
      await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
      if (mobile) await page.getByRole('button', { name: 'Bot details', exact: true }).click();
      const panel = page.getByRole('complementary', { name: 'Bot details', exact: true });
      await panel.getByRole('button', { name: 'Edit bot', exact: true }).click();
      await expect(panel.getByLabel('Name', { exact: true })).toHaveValue('Planner');
      const botPath = resolve(
        `.impeccable/review/pr41-${theme}-${mobile ? 'mobile' : 'desktop'}-bot-editor.png`,
      );
      await page.screenshot({ path: botPath });
      screenshots.push(botPath);
      await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
      await panel
        .getByRole('button', { name: 'Edit automation Morning review', exact: true })
        .click();
      const form = panel.getByRole('form', { name: 'Edit automation Morning review' });
      await expect(form.getByRole('textbox', { name: 'Prompt', exact: true })).toHaveValue(
        'Summarize today’s priorities.',
      );
      await form
        .getByRole('button', { name: 'Save automation', exact: true })
        .scrollIntoViewIfNeeded();
      const automationPath = resolve(
        `.impeccable/review/pr41-${theme}-${mobile ? 'mobile' : 'desktop'}-automation-editor.png`,
      );
      await page.screenshot({ path: automationPath });
      screenshots.push(automationPath);
      await form.getByLabel('Automation name', { exact: true }).fill('Updated review');
      await form.getByLabel(/^Schedule/).fill('30 9 * * 1-5');
      await form
        .getByRole('textbox', { name: 'Prompt', exact: true })
        .fill('Summarize the updated priorities.');
      await form.getByLabel('Enabled', { exact: true }).check();
      await form.getByLabel('Allow overlapping runs', { exact: true }).check();
      await form.getByRole('button', { name: 'Save automation', exact: true }).click();
      await expect(panel.getByRole('link', { name: 'Updated review', exact: true })).toBeVisible();
      expect(page.url()).toBe(backend.sessionUrl);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      // Restore the fixture for the next screenshot pair.
      const result = await page.request.get(`${backend.url}/api/automations`);
      const body = (await result.json()) as { automations: Array<{ id: number }> };
      await page.request.patch(`${backend.url}/api/automations/${body.automations[0]!.id}`, {
        data: {
          job_name: 'Morning review',
          enabled: false,
          schedule: '0 9 * * 1-5',
          user_prompt: 'Summarize today’s priorities.',
          can_overlap: false,
        },
      });
    }
  }
  expect(errors).toEqual([]);
} finally {
  await browser.close();
  await backend.close();
  await writeFile(
    resolve('.impeccable/review/pr41-browser-results.json'),
    JSON.stringify({ screenshots, errors }, null, 2),
  );
}
