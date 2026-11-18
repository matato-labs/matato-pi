import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { chromium, type BrowserContext, type Page } from 'playwright';
import { expect, test } from 'vitest';

import { ManagedBrowserDriver } from '../../src/browser/driver.ts';
import { BrowserCapture } from '../../src/browser/capture.ts';
import type { BrowserFrame, BrowserServerMessage } from '../../src/shared/browser.ts';
import { BrowserService } from '../../src/domain/browser/index.ts';

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'matato-driver-test-'));
  let context: BrowserContext;
  try {
    context = await chromium.launchPersistentContext(join(directory, 'profile'), {
      executablePath: '/usr/bin/chromium',
      chromiumSandbox: true,
      headless: true,
      viewport: { width: 1280, height: 720 },
      deviceScaleFactor: 1,
      acceptDownloads: false,
      env: {
        PATH: '/usr/bin',
        HOME: directory,
        XDG_CONFIG_HOME: directory,
        XDG_CACHE_HOME: directory,
      },
    });
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  return {
    context,
    directory,
    close: async () => {
      await context.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

function text(value: object): string {
  return JSON.stringify(value);
}

async function assertUnmatchedReleaseIgnored(
  driver: ManagedBrowserDriver,
  page: Page,
  targetId: string,
) {
  await page.evaluate(() => {
    for (const event of ['keyup', 'mousemove'])
      document.body.addEventListener(event, () => {
        document.body.dataset.unmatchedRelease = 'yes';
      });
  });
  await driver.input(targetId, { kind: 'key', action: 'up', key: 'A' });
  await driver.input(targetId, { kind: 'pointer', action: 'up', button: 'left', x: 80, y: 40 });
  expect(await page.locator('body').getAttribute('data-unmatched-release')).toBeNull();
}

test('viewer sees actual popup target without moving MCP selection; takeover detaches listeners and return restores bot target', async ({
  onTestFinished,
}) => {
  const { context, directory, close } = await fixture();
  onTestFinished(close);
  const bot = context.pages()[0]!;
  await bot.setContent(
    '<title>BOT_MARKER</title><h1>BOT_MARKER</h1><input aria-label="Bot input">',
  );
  const popup = await context.newPage();
  await popup.setContent(
    '<title>HUMAN_MARKER</title><h1>HUMAN_MARKER</h1><input aria-label="Human input">',
  );
  let changes = 0;
  const driver = new ManagedBrowserDriver(
    context,
    join(directory, 'output'),
    async () => {
      await context.close();
    },
    () => {
      changes++;
    },
  );
  onTestFinished(() => driver.close());
  await driver.initialize();
  const tabs = await driver.tabs();
  expect(tabs.map((tab) => tab.title)).toEqual(['BOT_MARKER', 'HUMAN_MARKER']);
  expect(tabs[0]!.targetId).not.toBe(tabs[1]!.targetId);
  expect(tabs.map((tab) => tab.botSelected)).toEqual([true, false]);
  expect(text((await driver.call('browser_snapshot', {})) as object)).toContain('BOT_MARKER');

  const frames: Array<Omit<BrowserFrame, 'generation' | 'browserId' | 'sequence'>> = [];
  await driver.capture([tabs[1]!.targetId], (frame) => frames.push(frame));
  await expect.poll(() => frames.length).toBeGreaterThan(0);
  expect(frames[0]).toMatchObject({ targetId: tabs[1]!.targetId, width: 1280, height: 720 });
  expect(Buffer.byteLength(frames[0]!.jpeg, 'base64')).toBeLessThanOrEqual(500000);
  expect(text((await driver.call('browser_snapshot', {})) as object)).toContain('BOT_MARKER');

  await driver.detachBot();
  await popup.locator('input').focus();
  await driver.input(tabs[1]!.targetId, { kind: 'text', text: 'fixture-only-human-input' });
  expect(await popup.locator('input').inputValue()).toBe('fixture-only-human-input');
  await popup.evaluate(() => {
    console.log('fixture-only-console');
    setTimeout(() => {
      throw new Error('fixture-only-pageerror');
    }, 0);
  });
  await expect.poll(async () => (await popup.pageErrors()).length).toBeGreaterThan(0);
  expect(await popup.consoleMessages()).not.toHaveLength(0);
  expect(await readdir(join(directory, 'output'))).toEqual([]);
  await driver.releaseInputs(tabs[1]!.targetId);
  const beforeDialog = frames.length;
  await popup.setContent(
    '<title>HUMAN_MARKER</title><button style="position:absolute;left:20px;top:20px;width:200px;height:50px" onclick="confirm(\'Fixture confirmation\')">Confirm</button>',
  );
  const shown = popup.waitForEvent('dialog');
  await driver.input(tabs[1]!.targetId, {
    kind: 'pointer',
    action: 'down',
    x: 100,
    y: 40,
    button: 'left',
  });
  const release = driver.input(tabs[1]!.targetId, {
    kind: 'pointer',
    action: 'up',
    x: 100,
    y: 40,
    button: 'left',
  });
  await shown;
  await release; // A modal is a human-input boundary, not permission to reopen bot admission.
  expect(changes).toBe(1);
  await expect.poll(async () => (await driver.tabs())[1]?.dialog?.type).toBe('confirm');
  await expect.poll(() => frames.length, { timeout: 2500 }).toBeGreaterThan(beforeDialog);
  await driver.input(tabs[1]!.targetId, { kind: 'dialog', accept: true });
  await assertUnmatchedReleaseIgnored(driver, popup, tabs[1]!.targetId);
  await driver.releaseInputs(tabs[1]!.targetId);
  await driver.refreshBot();
  expect(await popup.consoleMessages()).toHaveLength(0);
  expect(await popup.pageErrors()).toHaveLength(0);
  const returned = text((await driver.call('browser_snapshot', {})) as object);
  expect(returned).toContain('BOT_MARKER');
  expect(returned).not.toContain('fixture-only-human-input');

  await driver.capture([], (frame) => frames.push(frame));
  expect(context.pages()).toHaveLength(2);
  await driver.close();
});

test('disconnect during a real MCP refresh detaches the provisional connection and permits a later explicit return', async ({
  onTestFinished,
}) => {
  const { context, directory, close } = await fixture();
  onTestFinished(close);
  await context.pages()[0]!.setContent('<title>SAME_RUNTIME</title><h1>SAME_RUNTIME</h1>');
  const driver = new ManagedBrowserDriver(
    context,
    join(directory, 'output'),
    () => context.close(),
    () => {},
  );
  await driver.initialize();
  const service = new BrowserService({
    workspaceId: 'fixture',
    now: Date.now,
    secret: () => crypto.randomUUID(),
    launch: async () => driver,
  });
  onTestFinished(() => service.close());
  service.track(
    {
      id: 'one',
      name: 'Fixture',
      agent_id: 1,
      source: 'web',
      status: 'idle',
      session_file: null,
      pi_session_id: null,
      pinned_at: null,
      archived_at: null,
      last_activity_at: null,
      created_at: '',
      updated_at: '',
    },
    'g1',
  );
  await service.bot('one', 'g1', { type: 'call', name: 'browser_snapshot', arguments: {} });
  const messages: Array<BrowserServerMessage> = [];
  const viewer = service.connect(
    'one',
    service.admission('one').token,
    (message) => {
      messages.push(message);
      return true;
    },
    () => {},
  );
  await expect.poll(() => messages.some((message) => message.type === 'frame')).toBe(true);
  await service.message(viewer, { type: 'take' });
  const lease = messages.find((message) => message.type === 'lease');
  if (!lease || lease.type !== 'lease') throw new Error('Missing lease');
  let refreshed = () => {};
  let finish = () => {};
  const started = new Promise<void>((resolve) => {
    refreshed = resolve;
  });
  const held = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const refresh = driver.refreshBot.bind(driver);
  let hold = true;
  driver.refreshBot = async () => {
    await refresh();
    if (!hold) return;
    refreshed();
    await held;
  };

  const returning = service.message(viewer, { type: 'return', lease: lease.lease });
  const rejected = expect(returning).rejects.toThrow(/interrupted/);
  await started;
  const disconnected = service.disconnect(viewer);
  finish();
  await rejected;
  await disconnected;
  await expect(driver.call('browser_snapshot', {})).rejects.toThrow(/detached/);
  expect(service.metadata('one').status).toBe('disconnected');

  hold = false;
  const next = service.connect(
    'one',
    service.admission('one').token,
    () => true,
    () => {},
  );
  await service.message(next, { type: 'return', lease: lease.lease });
  expect(
    text(
      (await service.bot('one', 'g1', {
        type: 'call',
        name: 'browser_snapshot',
        arguments: {},
      })) as object,
    ),
  ).toContain('SAME_RUNTIME');
  expect(service.metadata('one').status).toBe('watching');
});

test('capture ACKs frames even when dimensions are rejected, bounds rate, and stops without closing the page', async ({
  onTestFinished,
}) => {
  const { context, close } = await fixture();
  onTestFinished(close);
  const page = context.pages()[0]!;
  await page.setContent(
    '<style>@keyframes slide{to{transform:translateX(400px)}}div{width:100px;height:100px;background:red;animation:slide .2s infinite alternate}</style><div></div>',
  );
  const cdp = await context.newCDPSession(page);
  const info: { targetInfo: { targetId: string } } = await cdp.send('Target.getTargetInfo');
  let events = 0;
  let acknowledgements = 0;
  const original = cdp.send.bind(cdp);
  // Observe the real protocol, without retaining frame contents or tool data.
  cdp.send = async (method, params) => {
    if (method === 'Page.screencastFrameAck') acknowledgements++;
    return original(method, params);
  };
  let rejectDimensions = false;
  cdp.on('Page.screencastFrame', (event: { metadata: { deviceWidth: number } }) => {
    events++;
    if (rejectDimensions) event.metadata.deviceWidth = 800;
  });
  const sent: Array<number> = [];
  let failed = false;
  const capture = new BrowserCapture(
    cdp,
    info.targetInfo.targetId,
    () => {
      sent.push(Date.now());
    },
    () => {
      failed = true;
    },
  );
  onTestFinished(() => capture.close());
  await capture.start();
  await expect.poll(() => sent.length).toBeGreaterThanOrEqual(4);
  expect(events).toBeGreaterThan(0);
  expect(acknowledgements).toBe(events);
  expect(failed).toBe(false);
  const beforeReject = events;
  const sentBeforeReject = sent.length;
  rejectDimensions = true;
  await expect.poll(() => events).toBeGreaterThan(beforeReject + 3);
  expect(acknowledgements).toBe(events);
  expect(sent.length).toBeLessThanOrEqual(sentBeforeReject + 1);
  for (let index = 1; index < sent.length; index++)
    expect(sent[index]! - sent[index - 1]!).toBeGreaterThanOrEqual(90);

  await capture.close();
  expect(page.isClosed()).toBe(false);
});
