import { chromium, expect, type Locator } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

import { themeBrowserFixture } from './themeBrowserFixture.js';

const output = '/tmp/matato-ui-icon-evidence';

async function compact(control: Locator) {
  await expect(control).toBeVisible();
  await expect(control.locator('span')).toHaveCSS('display', 'none');
  await expect(control).toHaveCSS('width', '44px');
  expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
}

await mkdir(output, { recursive: true });
const backend = await themeBrowserFixture();
const browser = await chromium.launch({ executablePath: '/usr/bin/brave', headless: true });
const errors: Array<string> = [];

try {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  await context.addInitScript(() => localStorage.setItem('matato-pi-theme', 'dark'));
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => {
    if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
  });
  await page.goto(backend.sessionUrl);
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
  expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
  await expect(page.locator('[data-theme]')).toHaveAttribute('data-theme', 'dark');

  // Existing icon-only actions outside the sidebars still reveal text on touch.
  const copy = page.getByRole('button', { name: 'Copy message', exact: true }).first();
  await expect(copy.locator('span')).toHaveCSS('position', 'static');
  expect((await copy.boundingBox())!.width).toBeGreaterThan(44);

  const left = page.locator('#session-sidebar');
  await page.getByRole('button', { name: 'Open menu', exact: true }).click();
  for (const name of ['New bot', 'Create a bot', 'Settings']) {
    await compact(left.getByRole('link', { name, exact: true }));
  }
  await compact(left.getByRole('button', { name: 'Add category', exact: true }));
  await left.getByRole('button', { name: 'Add category', exact: true }).click();
  await compact(left.getByRole('button', { name: 'Add', exact: true }));
  await compact(left.getByRole('button', { name: 'Cancel category', exact: true }));
  await left.getByRole('textbox', { name: 'Category name', exact: true }).fill('Work');
  await left.getByRole('button', { name: 'Add', exact: true }).click();
  const category = left.getByRole('button', { name: 'Work', exact: true });
  await expect(category.locator('span')).toHaveCSS('display', 'block');
  await expect(category).toHaveAttribute('aria-expanded', 'true');
  await category.click();
  await expect(category).toHaveAttribute('aria-expanded', 'false');
  await category.click();
  await expect(left.getByRole('link', { name: /^Planner/ })).toBeVisible();
  await left.getByRole('button', { name: 'Add category', exact: true }).click();
  await left.getByRole('textbox', { name: 'Category name', exact: true }).fill('Personal');
  await page.screenshot({ path: `${output}/left-menu.png` });
  await left.getByRole('button', { name: 'Cancel category', exact: true }).click();
  await expect(left.getByRole('textbox', { name: 'Category name' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(left).toBeHidden();

  const right = page.locator('#context-sidebar');
  await page.getByRole('button', { name: 'Bot details and automations', exact: true }).click();
  await compact(right.getByRole('button', { name: 'Edit bot', exact: true }));
  await right.getByRole('button', { name: 'Edit bot', exact: true }).click();
  await expect(right.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Planner');
  await compact(right.getByRole('button', { name: 'Save bot', exact: true }));
  await compact(right.getByRole('button', { name: 'Archive', exact: true }));
  await right.getByRole('textbox', { name: 'Name', exact: true }).fill('Planner updated');
  await right.getByRole('button', { name: 'Save bot', exact: true }).click();
  await expect(right.getByRole('heading', { name: 'Planner updated', exact: true })).toBeVisible();
  await expect(right.getByRole('link', { name: 'Morning review', exact: true })).toBeVisible();
  await expect(right.getByText('Paused', { exact: true })).toBeVisible();
  await right.getByRole('button', { name: 'Edit automation Morning review', exact: true }).click();
  const form = right.getByRole('form', { name: 'Edit automation Morning review', exact: true });
  await expect(form.getByRole('textbox', { name: 'Automation name', exact: true })).toHaveValue(
    'Morning review',
  );
  await compact(form.getByRole('button', { name: 'Save automation', exact: true }));
  await compact(form.getByRole('button', { name: 'Cancel', exact: true }));
  await form.getByRole('button', { name: 'Save automation', exact: true }).scrollIntoViewIfNeeded();
  await page.mouse.move(380, 30);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.screenshot({ path: `${output}/right-menu.png` });
  await form.getByRole('textbox', { name: 'Automation name', exact: true }).fill('Discard this');
  await form.getByRole('button', { name: 'Cancel', exact: true }).click();
  await right.getByRole('button', { name: 'Edit automation Morning review', exact: true }).click();
  await expect(form.getByRole('textbox', { name: 'Automation name', exact: true })).toHaveValue(
    'Morning review',
  );
  await form.getByRole('textbox', { name: 'Automation name', exact: true }).fill('Daily review');
  await form.getByRole('button', { name: 'Save automation', exact: true }).click();
  await expect(right.getByRole('link', { name: 'Daily review', exact: true })).toBeVisible();

  await page.goto(`${backend.url}/agents/new`);
  const outsideSave = page.getByRole('button', { name: 'Save bot', exact: true });
  await expect(outsideSave.locator('span')).toHaveCSS('display', 'block');
  expect((await outsideSave.boundingBox())!.width).toBeGreaterThan(44);

  const desktop = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await desktop.addInitScript(() => localStorage.setItem('matato-pi-theme', 'dark'));
  await desktop.goto(backend.sessionUrl);
  await desktop.getByRole('button', { name: 'Add category', exact: true }).click();
  await desktop.getByRole('textbox', { name: 'Category name', exact: true }).fill('Personal');
  await desktop.getByRole('button', { name: 'Edit bot', exact: true }).click();
  await compact(desktop.getByRole('button', { name: 'Save bot', exact: true }));
  await desktop.screenshot({ path: `${output}/desktop.png` });
  const save = desktop.getByRole('button', { name: 'Save bot', exact: true });
  await save.hover();
  await expect(desktop.getByRole('tooltip', { name: 'Save bot', exact: true })).toBeVisible();
  await desktop.mouse.move(700, 500);
  await expect(desktop.getByRole('tooltip', { name: 'Save bot', exact: true })).toHaveCount(0);
  await save.focus();
  await expect(desktop.getByRole('tooltip', { name: 'Save bot', exact: true })).toBeVisible();
  await desktop.keyboard.press('Escape');
  expect(errors).toEqual([]);
  console.log(JSON.stringify({ result: 'PASS', coarseTouch: true, errors, output }));
} finally {
  await browser.close();
  await backend.close();
}
