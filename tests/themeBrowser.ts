import { chromium, expect, type Locator, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { borderless } from './themeBrowserAssertions.js';
import { themeBrowserFixture } from './themeBrowserFixture.js';

const output = resolve('.impeccable/review');
const themes = ['light', 'dark'] as const;
const failures: Array<string> = [];
const checks: Array<string> = [];

async function check(name: string, run: () => Promise<void>) {
  try {
    await run();
    checks.push(name);
  } catch (error) {
    failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
}

async function reachable(scope: Page | Locator, name: string) {
  const control = scope.getByRole('button', { name, exact: true });
  await expect(control).toBeVisible();
  expect(
    await control.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return box.left >= 0 && box.right <= innerWidth && hit !== null && node.contains(hit);
    }),
  ).toBe(true);
}

async function theme(page: Page, value: string) {
  await page.getByRole('combobox', { name: 'Theme', exact: true }).selectOption(value);
  await expect(page.locator('[data-theme]')).toHaveAttribute('data-theme', value);
  expect(await page.evaluate(() => localStorage.getItem('matato-pi-theme'))).toBe(value);
}

async function surface(control: Locator, parent = false) {
  return control.evaluate((node, useParent) => {
    const context = document.createElement('canvas').getContext('2d')!;
    const ancestors: Array<Element> = [];
    for (
      let element = useParent ? node.parentElement : node;
      element;
      element = element.parentElement
    ) {
      ancestors.unshift(element);
    }
    context.fillStyle = '#fff';
    context.fillRect(0, 0, 1, 1);
    for (const element of ancestors) {
      context.fillStyle = getComputedStyle(element).backgroundColor;
      context.fillRect(0, 0, 1, 1);
    }
    return Array.from(context.getImageData(0, 0, 1, 1).data);
  }, parent);
}

async function expectFilledSurface(control: Locator) {
  await expect(control).toBeVisible();
  await expect
    .poll(
      async () =>
        JSON.stringify(await surface(control)) !== JSON.stringify(await surface(control, true)),
      { message: 'Control must differ from its parent by fill' },
    )
    .toBe(true);
}

async function canvas(page: Page, value: string) {
  const color = value === 'light' ? 'rgb(255, 255, 255)' : 'rgb(17, 17, 17)';
  await expect(page.locator('[data-theme]')).toHaveCSS('background-color', color);
}

async function navigationAppearance(page: Page) {
  const selected = page.getByRole('link', { name: /^Planner(?: — New answer)?$/ });
  await expect(selected).toHaveAttribute('aria-current', 'page');
  await expectFilledSurface(selected);
  expect(await surface(selected)).not.toEqual(
    await surface(page.getByRole('link', { name: 'Research', exact: true })),
  );
  for (const control of [page.getByRole('link', { name: 'Research', exact: true })]) {
    await expect(control).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(control).toHaveCSS('border-radius', '6px');
  }
  await page.getByRole('link', { name: 'Research', exact: true }).hover();
  await expect(page.getByRole('link', { name: 'Research', exact: true })).toHaveCSS(
    'background-color',
    'rgba(0, 0, 0, 0)',
  );
  await expect(selected).toHaveCSS('border-radius', '6px');
  await borderless(page);
}

async function keyboardFocus(page: Page) {
  const picker = page.getByRole('combobox', { name: 'Theme', exact: true });
  await picker.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(picker).toBeFocused();
  expect(
    await picker.evaluate((node) => {
      const style = getComputedStyle(node);
      const context = document.createElement('canvas').getContext('2d')!;
      context.fillStyle = style.outlineColor;
      context.fillRect(0, 0, 1, 1);
      return (
        node.matches(':focus-visible') &&
        parseFloat(style.outlineWidth) >= 2 &&
        style.outlineStyle !== 'none' &&
        context.getImageData(0, 0, 1, 1).data[3]! > 0
      );
    }),
    'Keyboard focus must have a visible outline',
  ).toBe(true);
}

async function composerAppearance(page: Page) {
  const message = page.getByRole('textbox', { name: 'Message', exact: true });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await expect(send).toHaveCSS('width', '36px');
  await expect(send).toHaveCSS('height', '36px');
  expect(
    await send.evaluate((node) => parseFloat(getComputedStyle(node).borderRadius)),
  ).toBeGreaterThanOrEqual(18);
  expect((await page.locator('#composer-box').boundingBox())!.height).toBeLessThan(110);
  // The textarea can be transparent inside a filled composer surface.
  expect(await surface(message)).not.toEqual(await surface(page.locator('[data-theme]')));
  await message.fill('');
  await expect(send).toBeDisabled();
  const disabledOpacity = await send.evaluate((node) => getComputedStyle(node).opacity);
  await message.fill('Keep this unsent draft.');
  await expect(send).toBeEnabled();
  await reachable(page, 'Send');
  await expectFilledSurface(send);
  expect(await send.evaluate((node) => getComputedStyle(node).opacity)).not.toBe(disabledOpacity);
  const contrast = await send.evaluate((node) => {
    const style = getComputedStyle(node);
    const context = document.createElement('canvas').getContext('2d')!;
    const [foreground, background] = [style.color, style.backgroundColor].map((color) => {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const channels = Array.from(context.getImageData(0, 0, 1, 1).data)
        .slice(0, 3)
        .map((v) => {
          const linear = v / 255;
          return linear <= 0.04045 ? linear / 12.92 : ((linear + 0.055) / 1.055) ** 2.4;
        });
      return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
    });
    return (
      (Math.max(foreground!, background!) + 0.05) / (Math.min(foreground!, background!) + 0.05)
    );
  });
  expect(contrast, 'Send icon must contrast with its fill').toBeGreaterThanOrEqual(3);
  await borderless(page);
}

async function workspace(page: Page, sessionUrl: string, mobile: boolean) {
  await page.goto(sessionUrl);
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
  await expect(page.locator('#messages')).toContainText('Today’s priorities');
  await expect(page.locator('#messages ol')).toHaveCount(2);
  await noOverflow(page);
  await reachable(page, 'Send');
  await reachable(page, 'Bot details');
  if (mobile) {
    await reachable(page, 'Open menu');
    await page.getByRole('button', { name: 'Open menu', exact: true }).click();
    await reachable(
      page.getByRole('complementary', { name: 'Sessions', exact: true }),
      'Close menu',
    );
  }
  await expect(page.getByRole('link', { name: 'Research', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: /^Planner(?: — New answer)?$/ })).toBeVisible();
}

async function captures(page: Page, sessionUrl: string, mobile: boolean) {
  for (const value of themes) {
    await check(`${value}/${mobile ? 'mobile' : 'desktop'} capture and persistence`, async () => {
      await page.goto(`${new URL(sessionUrl).origin}/settings`);
      await theme(page, value);
      await keyboardFocus(page);
      await workspace(page, sessionUrl, mobile);
      await expect(page.getByRole('combobox', { name: 'Theme', exact: true })).toHaveCount(0);
      const message = page.getByRole('textbox', { name: 'Message', exact: true });
      // The drawer hides the transcript from accessibility while it is open.
      if (mobile) {
        await page
          .getByRole('complementary', { name: 'Sessions', exact: true })
          .getByRole('button', { name: 'Close menu', exact: true })
          .click();
        await message.fill('Keep this unsent draft.');
        await page.getByRole('button', { name: 'Open menu', exact: true }).click();
      } else {
        await message.fill('Keep this unsent draft.');
      }
      expect(page.url()).toBe(sessionUrl);
      await navigationAppearance(page);
      if (mobile)
        await page
          .getByRole('complementary', { name: 'Sessions', exact: true })
          .getByRole('button', { name: 'Close menu', exact: true })
          .click();
      await expect(message).toHaveValue('Keep this unsent draft.');
      await composerAppearance(page);
      await page.reload();
      await expect(page.locator('[data-theme]')).toHaveAttribute('data-theme', value);
      await expect(page.locator('#messages')).toContainText('Today’s priorities');
      await message.fill('Keep this unsent draft.');
      await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
      await canvas(page, value);
      await borderless(page);
      await noOverflow(page);
      await message.blur();
      await page.screenshot({
        path: resolve(output, `soft-${value}-${mobile ? 'mobile' : 'desktop'}.png`),
        animations: 'disabled',
      });
    });
  }
}

async function responsiveBoundary(page: Page, sessionUrl: string, width: number) {
  const mobile = width < 900;
  await page.setViewportSize({ width, height: 900 });
  await page.goto(sessionUrl);
  const menu = page.locator('#mobile-menu-button');
  const sessions = page.locator('#session-sidebar');
  const panel = page.locator('#context-sidebar');
  const main = page.getByRole('main', { includeHidden: true });
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(main).toHaveAttribute('aria-hidden', 'false');
  await expect(menu).toBeVisible({ visible: mobile });
  await expect(sessions).toBeVisible({ visible: !mobile });
  await expect(sessions).toHaveAttribute('data-open', 'false');
  await noOverflow(page);
  if (mobile) {
    await menu.click();
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    await expect(sessions).toHaveAttribute('data-open', 'true');
    await expect(sessions).toBeVisible();
    await expect(main).toHaveAttribute('aria-hidden', 'true');
    await reachable(sessions, 'Close menu');
    await noOverflow(page);
    await sessions.getByRole('button', { name: 'Close menu', exact: true }).click();
    await expect(sessions).toBeHidden();
    await expect(main).toHaveAttribute('aria-hidden', 'false');
  }
  const detailsButton = page.locator('#details-button');
  if ((await detailsButton.getAttribute('aria-expanded')) === 'true') {
    await detailsButton.click();
  }
  await expect(panel).toBeHidden();
  await detailsButton.click();
  await expect(detailsButton).toHaveAttribute('aria-expanded', 'true');
  await expect(panel).toHaveAttribute('data-open', 'true');
  await expect(panel).toBeVisible();
  await expect(main).toHaveAttribute('aria-hidden', String(mobile));
  await expect(page.getByRole('complementary', { name: 'Bot details', exact: true })).toBeVisible();
  await noOverflow(page);
  await panel.getByRole('button', { name: 'Close bot details', exact: true }).click();
  await expect(detailsButton).toHaveAttribute('aria-expanded', 'false');
  await expect(panel).toBeHidden();
  await expect(main).toHaveAttribute('aria-hidden', 'false');
}

async function details(page: Page, sessionUrl: string) {
  await page.goto(sessionUrl);
  if (!(await page.getByRole('complementary', { name: 'Bot details', exact: true }).isVisible())) {
    await page.getByRole('button', { name: 'Bot details', exact: true }).click();
  }
  await expect(page.getByRole('complementary', { name: 'Bot details', exact: true })).toBeVisible();
  const automation = page.getByRole('link', { name: 'Morning review', exact: true });
  await expect(automation).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(automation).toHaveCSS('border-radius', '6px');
  await page.getByText('Instructions', { exact: true }).click();
  await expect(
    page.getByText(
      'Turn daily priorities into a short, practical plan. Keep tasks clear and actionable.',
      { exact: true },
    ),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Morning review', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
  if (!(await page.getByRole('complementary', { name: 'Bot details', exact: true }).isVisible())) {
    await page.getByRole('button', { name: 'Bot details', exact: true }).click();
  }
  await page
    .getByRole('button', { name: 'Actions for automation Morning review', exact: true })
    .click();
  await page.getByRole('button', { name: 'Delete automation Morning review', exact: true }).click();
  await page.getByRole('button', { name: 'Cancel deletion', exact: true }).click();
  await page.getByRole('button', { name: 'Close bot details', exact: true }).click();
  await noOverflow(page);
  await borderless(page);
}

async function agentCrud(page: Page, url: string, value: string) {
  await page.goto(`${url}/settings`);
  await theme(page, value);
  await page.goto(`${url}/agents/new`);
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(`Theme check ${value}`);
  await page
    .getByRole('textbox', { name: 'Instructions', exact: true })
    .fill('Synthetic verification bot.');
  const route = page.url();
  await expect(page.getByRole('combobox', { name: 'Theme', exact: true })).toHaveCount(0);
  expect(page.url()).toBe(route);
  await canvas(page, value);
  for (const label of ['Name', 'Instructions']) {
    await expect(page.getByRole('textbox', { name: label, exact: true })).toHaveCSS(
      'border-radius',
      '6px',
    );
  }
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(
    `Theme check ${value}`,
  );
  await expect(page.getByRole('textbox', { name: 'Instructions', exact: true })).toHaveValue(
    'Synthetic verification bot.',
  );
  await borderless(page);
  await page.getByRole('button', { name: 'Save bot', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
  if (!(await page.getByRole('complementary', { name: 'Bot details', exact: true }).isVisible())) {
    await page.getByRole('button', { name: 'Bot details', exact: true }).click();
  }
  await page.getByRole('button', { name: 'Edit bot', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(`Updated ${value}`);
  await page.getByRole('button', { name: 'Save bot', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Edit bot', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(
    `Updated ${value}`,
  );
  await page.getByRole('button', { name: 'Archive', exact: true }).click();
  await page.getByRole('button', { name: 'Archive bot', exact: true }).click();
  await expect(page.getByText('Archived', { exact: true }).first()).toBeVisible();
}

async function settings(page: Page, url: string, value: string) {
  await page.goto(`${url}/settings`);
  await theme(page, value === 'light' ? 'dark' : 'light');
  await page.getByRole('textbox', { name: 'Timezone', exact: true }).fill('Europe/Berlin');
  const route = page.url();
  const timezone = page.getByRole('textbox', { name: 'Timezone', exact: true });
  await theme(page, value);
  expect(page.url()).toBe(route);
  await expectFilledSurface(timezone);
  const navigation = page.getByRole('navigation', { name: 'Settings', exact: true });
  await expect(navigation).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expectFilledSurface(navigation.getByRole('link', { name: 'Settings', exact: true }));
  await expect(navigation.getByRole('link', { name: 'Channels', exact: true })).toHaveCSS(
    'background-color',
    'rgba(0, 0, 0, 0)',
  );
  for (const field of [
    timezone,
    page.getByRole('combobox', { name: 'Model', exact: true }),
    page.getByRole('combobox', { name: 'Thinking level', exact: true }),
  ]) {
    await expect(field).toHaveCSS('border-radius', '6px');
  }
  await canvas(page, value);
  await borderless(page);
  await page.screenshot({
    path: resolve(output, `soft-${value}-settings-desktop.png`),
    animations: 'disabled',
  });
  await expect(page.getByRole('textbox', { name: 'Timezone', exact: true })).toHaveValue(
    'Europe/Berlin',
  );
  await page.getByRole('button', { name: 'Save defaults', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Project defaults saved' }),
  ).toBeVisible();
  await noOverflow(page);
}

async function channels(page: Page, url: string, value: string) {
  await page.goto(`${url}/settings`);
  await theme(page, value);
  await page.goto(`${url}/settings/channels`);
  await expect(page.getByRole('heading', { name: 'Telegram', exact: true })).toBeVisible();
  await page.getByLabel(/^Bot token/).fill('synthetic-token-not-a-secret');
  await page.getByRole('textbox', { name: /^Allow list/ }).fill('123456');
  const route = page.url();
  await expect(page.getByRole('combobox', { name: 'Theme', exact: true })).toHaveCount(0);
  expect(page.url()).toBe(route);
  await canvas(page, value);
  await expect(page.getByLabel(/^Bot token/)).toHaveValue('synthetic-token-not-a-secret');
  await expect(page.getByRole('textbox', { name: /^Allow list/ })).toHaveValue('123456');
  await borderless(page);
  await page.getByRole('button', { name: 'Save and connect', exact: true }).click();
  await expect(page.getByText('Verified bot:', { exact: false })).toBeVisible();
  await page.getByRole('link', { name: 'Discord', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Discord', exact: true })).toBeVisible();
  await noOverflow(page);
}

await mkdir(output, { recursive: true });
const backend = await themeBrowserFixture();
const browser = await chromium.launch({ executablePath: '/usr/bin/brave', headless: true });
const errors: Array<string> = [];

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => {
    if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
  });
  await check(
    'General Settings preference survives return to Conversations without saving defaults',
    async () => {
      const settingsWrites: Array<string> = [];
      page.on('request', (request) => {
        if (request.method() !== 'GET' && new URL(request.url()).pathname === '/api/ui/settings')
          settingsWrites.push(request.method());
      });
      await page.goto(backend.sessionUrl);
      await page.getByRole('link', { name: 'Settings', exact: true }).click();
      await theme(page, 'dark');
      await page.getByRole('link', { name: 'Conversations', exact: true }).click();
      await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
      await expect(page.locator('[data-theme]')).toHaveAttribute('data-theme', 'dark');
      expect(await page.evaluate(() => localStorage.getItem('matato-pi-theme'))).toBe('dark');
      await expect(
        page.locator('#session-sidebar').getByRole('combobox', { name: 'Theme', exact: true }),
      ).toHaveCount(0);
      await expect(page.getByRole('combobox', { name: 'Theme', exact: true })).toHaveCount(0);
      expect(settingsWrites).toEqual([]);
    },
  );
  await captures(page, backend.sessionUrl, false);
  await check('desktop details and automation controls', () => details(page, backend.sessionUrl));
  for (const value of themes) {
    await check(`${value} bot CRUD and form preservation`, () =>
      agentCrud(page, backend.url, value),
    );
    await check(`${value} settings and form preservation`, () =>
      settings(page, backend.url, value),
    );
    await check(`${value} channels and form preservation`, () =>
      channels(page, backend.url, value),
    );
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await captures(page, backend.sessionUrl, true);
  await check('mobile details and automation controls', () => details(page, backend.sessionUrl));
  for (const width of [899, 900]) {
    await check(`${width}px CSS visibility and ARIA boundary`, () =>
      responsiveBoundary(page, backend.sessionUrl, width),
    );
  }
  await check('browser/network errors', async () => {
    expect(errors).toEqual([]);
  });
} finally {
  await browser.close();
  await backend.close();
  await writeFile(
    resolve(output, 'themeBrowserResults.json'),
    JSON.stringify({ checks, failures, errors }, null, 2),
  );
}
console.log(JSON.stringify({ checks, failures, errors }, null, 2));
if (failures.length) process.exitCode = 1;
