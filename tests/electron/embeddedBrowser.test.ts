import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { build } from 'esbuild';
import {
  _electron,
  chromium,
  type BrowserContext,
  type ElectronApplication,
  type Locator,
  type Page,
} from 'playwright';
import { expect, test, type TestInfo } from '@playwright/test';

import { createBrowserFixture } from '../support/browser/fixture.ts';
import { createEnvironment } from '../support/environment.ts';
import { createMockPi } from '../support/pi/mockPi.ts';
import type { MockLog, PiScenario } from '../support/pi/scenario.ts';
import { createTestBed, type TestBed } from '../support/testBed.ts';

const fixtureUrl = 'http://browser.fixture.invalid/';
const scenario: PiScenario = {
  turns: [
    {
      requests: [
        {
          path: '/api/internal/browser/mcp',
          method: 'POST',
          json: {
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'browser_navigate', arguments: { url: fixtureUrl } },
          },
        },
      ],
      text: 'I opened the synthetic fixture. You can complete its disposable sign-in in Browser.',
    },
    {
      requests: [
        {
          path: '/api/internal/browser/mcp',
          method: 'POST',
          json: {
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: 'browser_snapshot', arguments: {} },
          },
        },
        {
          path: '/api/internal/browser/mcp',
          method: 'POST',
          json: {
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'browser_navigate', arguments: { url: `${fixtureUrl}dialog` } },
          },
        },
      ],
      text: 'The bot can continue in the same fixture browser.',
    },
    {
      requests: [
        {
          path: '/api/internal/browser/mcp',
          method: 'POST',
          json: {
            jsonrpc: '2.0',
            id: 4,
            method: 'tools/call',
            params: { name: 'browser_snapshot', arguments: {} },
          },
        },
      ],
      text: 'The fixture dialog was confirmed.',
    },
  ],
};

test.beforeAll(async () => {
  await build({
    entryPoints: ['tests/support/browser/electronMain.ts'],
    outfile: 'dist/browserSmoke/main.js',
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    target: 'node24',
  });
  await cp('dist/desktop/preload.cjs', 'dist/browserSmoke/preload.cjs');
});

test.afterAll(async () => {
  await rm('dist/browserSmoke', { recursive: true, force: true });
});

async function evidence(page: Page, info: TestInfo, name: string) {
  const directory = process.env.MATATO_BROWSER_EVIDENCE_DIR ?? info.outputPath('screenshots');
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: join(directory, name), animations: 'disabled' });
}

async function startConversation(base: string) {
  const send = async <T extends object>(path: string, body: object): Promise<T> => {
    const response = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
    });
    expect(response.ok).toBe(true);
    return response.json() as Promise<T>;
  };
  const { agent } = await send<{ agent: { id: number } }>('/api/ui/agents', {
    name: 'Browser guide',
    instructions: 'Use only the synthetic browser fixture.',
  });
  const { session } = await send<{ session: { id: string } }>('/api/ui/sessions', {
    agent_id: agent.id,
  });
  return session.id;
}

async function visible(locator: Locator) {
  await locator.waitFor({ state: 'visible', timeout: 15000 });
  expect(await locator.isVisible()).toBe(true);
}

async function openFixture(page: Page, base: string, sessionId: string) {
  await page.goto(`${base}/sessions/${sessionId}`);
  await page
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('Open the synthetic browser fixture.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await visible(page.getByRole('img', { name: 'Bot browser viewport', exact: true }));
  await visible(page.getByText('Watching', { exact: true }));
  await visible(page.getByText(fixtureUrl, { exact: true }));
  expect(await page.getByRole('combobox', { name: 'Viewed browser tab' }).count()).toBe(0);
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Keep this unsent draft.');
}

async function point(page: Page, x: number, y: number) {
  const image = page.getByRole('img', { name: 'Bot browser viewport', exact: true });
  await image.scrollIntoViewIfNeeded();
  const box = await image.boundingBox();
  if (!box) throw new Error('Browser image has no bounds');
  await page.mouse.click(box.x + (x * box.width) / 1280, box.y + (y * box.height) / 720);
}

async function signIn(page: Page) {
  await page.getByRole('button', { name: 'Take control', exact: true }).click();
  await visible(page.getByText('You control · bot browser tools paused', { exact: true }));
  await point(page, 220, 266);
  await page.getByLabel('Text for the selected page field', { exact: true }).fill('fixture-user');
  await page.getByRole('button', { name: 'Send text to page', exact: true }).click();
  await point(page, 220, 352);
  await page
    .getByLabel('Text for the selected page field', { exact: true })
    .fill('fixture-password');
  await page.getByRole('button', { name: 'Send text to page', exact: true }).click();
  await point(page, 200, 439);
  await visible(page.getByText('http://browser.fixture.invalid/account', { exact: true }));
}

async function resume(page: Page) {
  await page.getByRole('button', { name: 'Return control to bot', exact: true }).click();
  await visible(page.getByText('Watching', { exact: true }));
  await expect
    .poll(() => page.getByRole('textbox', { name: 'Message', exact: true }).inputValue())
    .toBe('Keep this unsent draft.');
  await page
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('Continue from the fixture.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await visible(
    page.getByText('The bot can continue in the same fixture browser.', { exact: true }),
  );
}

async function confirmDialog(page: Page, info: TestInfo) {
  await page.getByRole('button', { name: 'Take control', exact: true }).click();
  await visible(page.getByText('You control · bot browser tools paused', { exact: true }));
  await point(page, 180, 439);
  await visible(page.getByRole('region', { name: 'Website dialog', exact: true }));
  await evidence(page, info, 'privateWebDialog.png');
  await page.getByRole('button', { name: 'Accept website dialog', exact: true }).click();
  await page
    .getByRole('region', { name: 'Website dialog', exact: true })
    .waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Return control to bot', exact: true }).click();
  await visible(page.getByText('Watching', { exact: true }));
  await page
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('Check the fixture dialog.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await visible(page.getByText('The fixture dialog was confirmed.', { exact: true }));
}

function browserReply(logs: Array<MockLog>, id: number) {
  const reply = logs
    .filter((entry) => entry.type === 'http')
    .find(
      ({ path, body }) =>
        path === '/api/internal/browser/mcp' &&
        body !== null &&
        typeof body === 'object' &&
        !Array.isArray(body) &&
        body.id === id,
    );
  expect(reply).toMatchObject({ status: 200, body: { result: { content: expect.any(Array) } } });
  expect(reply?.body).not.toMatchObject({ result: { isError: true } });
  return JSON.stringify(reply?.body);
}

function checkBotEvidence(logs: Array<MockLog>) {
  expect(browserReply(logs, 1)).toContain('One browser. Your next step.');
  const resumed = browserReply(logs, 2);
  expect(resumed).toContain('Signed in to the fixture');
  expect(resumed).toContain('http://browser.fixture.invalid/account');
  expect(resumed).toContain('Session cookie confirmed');
  expect(JSON.stringify(logs)).not.toContain('fixture-password');
  expect(JSON.stringify(logs)).not.toContain('fixture-user');
}

test('private web watches and controls the same isolated browser in Light, Dark and mobile', async ({
  browserName: _browserName,
}, info) => {
  const fixture = await createBrowserFixture();
  let bed: TestBed | undefined;
  let browser: BrowserContext | undefined;
  try {
    bed = await createTestBed(scenario, {
      imports: [resolve('tests/support/browser/preload.ts')],
      environment: { MATATO_TEST_BROWSER_FIXTURE_PORT: String(fixture.port) },
    });
    browser = await chromium.launchPersistentContext(join(bed.root, 'brave-profile'), {
      executablePath: '/usr/bin/brave',
      chromiumSandbox: true,
      headless: true,
      viewport: { width: 1440, height: 900 },
      env: bed.environment,
    });
    await browser.tracing.start({ screenshots: true, snapshots: true });
    const page = browser.pages()[0]!;
    const id = await startConversation(bed.url);
    await openFixture(page, bed.url, id);
    await evidence(page, info, 'privateWebLightWatch.png');

    const separator = page.getByRole('separator', { name: 'Resize browser' });
    const bounds = (await separator.boundingBox())!;
    const start = bounds.x + bounds.width / 2;
    await page.mouse.move(start, 420);
    await page.mouse.down();
    await page.mouse.move(start - 600, 420, { steps: 12 });
    await page.mouse.up();
    await page.mouse.move(10, 820);

    const panel = page.getByRole('complementary', { name: 'Browser', exact: true });
    const image = panel.getByRole('img', { name: 'Bot browser viewport' });
    await expect.poll(async () => (await panel.boundingBox())?.width).toBeGreaterThan(900);
    expect((await image.boundingBox())!.width).toBeGreaterThan(900);
    const chat = page.getByRole('main');
    const composer = chat.getByRole('textbox', { name: 'Message' });
    expect((await chat.boundingBox())!.width).toBeGreaterThanOrEqual(288);
    await visible(composer);
    await evidence(page, info, 'privateWebExpandedSidebar.png');

    await page.setViewportSize({ width: 1024, height: 768 });
    await expect.poll(async () => (await panel.boundingBox())?.width).toBeLessThanOrEqual(552);
    expect((await panel.boundingBox())!.x + (await panel.boundingBox())!.width).toBe(1024);
    await visible(composer);
    await page.setViewportSize({ width: 1440, height: 900 });

    await page.evaluate(() => localStorage.setItem('matato-pi-theme', 'dark'));
    await page.reload();
    await page.getByRole('button', { name: 'Open browser', exact: true }).click();
    await visible(page.getByRole('img', { name: 'Bot browser viewport', exact: true }));
    await signIn(page);
    expect(fixture.signIns()).toBe(1);
    await evidence(page, info, 'privateWebDarkControl.png');
    await resume(page);
    checkBotEvidence(bed.pi.records());
    await confirmDialog(page, info);
    const dialogSnapshot = browserReply(bed.pi.records(), 4);
    expect(dialogSnapshot).toContain('http://browser.fixture.invalid/dialog');
    expect(dialogSnapshot).toContain(': Confirmed\\n');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Open browser', exact: true }).click();
    await visible(page.getByRole('button', { name: 'Return to chat', exact: true }));
    for (const action of await page.getByRole('button').all()) {
      if (!(await action.isVisible())) continue;
      const bounds = await action.boundingBox();
      expect(bounds?.width).toBeGreaterThanOrEqual(44);
      expect(bounds?.height).toBeGreaterThanOrEqual(44);
      expect(await action.innerText()).toBe('');
      expect(await action.getAttribute('aria-label')).toBeTruthy();
    }
    await expect
      .poll(() =>
        page
          .getByRole('img', { name: 'Bot browser viewport', exact: true })
          .evaluate((image: HTMLImageElement) => image.naturalWidth),
      )
      .toBe(1280);
    expect(await panel.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
    const mobileImage = (await image.boundingBox())!;
    expect(mobileImage.x).toBe(0);
    expect(mobileImage.width).toBe(390);
    await evidence(page, info, 'privateWebMobile.png');
    await page.getByRole('button', { name: 'Return to chat', exact: true }).click();
    await visible(page.getByRole('textbox', { name: 'Message', exact: true }));
  } finally {
    try {
      if (browser && process.env.MATATO_BROWSER_EVIDENCE_DIR)
        await browser.tracing.stop({
          path: join(process.env.MATATO_BROWSER_EVIDENCE_DIR, 'privateWebContextTrace.zip'),
        });
      await browser?.close().catch(async (error: Error) => {
        await bed?.cli.stop(); // Retain storage if browser termination is unconfirmed.
        throw error;
      });
      await bed?.close();
    } finally {
      await fixture.close();
    }
  }
});

test('actual Electron retains sandbox restrictions through watch, sign-in and return', async ({
  browserName: _browserName,
}, info) => {
  const fixture = await createBrowserFixture();
  const root = await mkdtemp(join(tmpdir(), 'matato-browser-electron-'));
  const pi = createMockPi(root, scenario);
  const environment = {
    ...createEnvironment(root, pi.path),
    MATATO_TEST_BROWSER_FIXTURE_PORT: String(fixture.port),
  };
  let electron: ElectronApplication | undefined;
  try {
    electron = await _electron.launch({
      executablePath: resolve('node_modules/electron/dist/electron'),
      args: [resolve('dist/browserSmoke/main.js')],
      env: environment,
      chromiumSandbox: true,
    });
    const page = await electron.firstWindow();
    await page.waitForURL('http://127.0.0.1:*/**');
    const base = new URL(page.url()).origin;
    const id = await startConversation(base);
    await openFixture(page, base, id);
    // Electron's ProcessMetric.sandboxed is macOS/Windows-only. Check this owned Linux renderer.
    const renderers = await electron.evaluate(({ app }) =>
      app
        .getAppMetrics()
        .filter((metric) => metric.type === 'Tab')
        .map((metric) => metric.pid),
    );
    expect(renderers.length).toBeGreaterThan(0);
    for (const pid of renderers) {
      const status = await readFile(`/proc/${pid}/status`, 'utf8');
      expect(status).toMatch(/^Seccomp:\s+2$/m);
      expect(status).toMatch(/^NoNewPrivs:\s+1$/m);
      expect(status).toMatch(/^CapEff:\s+0+$/m);
      expect(
        status
          .match(/^NSpid:\s+(.+)$/m)?.[1]
          ?.trim()
          .split(/\s+/).length,
      ).toBeGreaterThan(1);
      expect(await readFile(`/proc/${pid}/cmdline`, 'utf8')).not.toContain('--no-sandbox');
    }
    expect(await page.evaluate(() => 'require' in window || 'process' in window)).toBe(false);
    await signIn(page);
    expect(fixture.signIns()).toBe(1);
    await evidence(page, info, 'electronControl.png');
    await resume(page);
    checkBotEvidence(pi.records());
  } finally {
    try {
      await electron?.close();
      expect(pi.runningPids()).toEqual([]);
      await rm(root, { recursive: true, force: true });
    } finally {
      await fixture.close();
    }
  }
});
