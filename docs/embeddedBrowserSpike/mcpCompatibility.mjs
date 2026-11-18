import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';

// Resolve the extension's production pin, never the different root dev dependency.
const require = createRequire(resolve('pi-package/package.json'));
const { createConnection } = require('@playwright/mcp');
const { chromium } = require('playwright');
const versions = {
  mcp: require('@playwright/mcp/package.json').version,
  playwright: require('playwright/package.json').version,
};
assert.equal(versions.mcp, '0.0.84');
assert.equal(versions.playwright, '1.65.0-alpha-2026-10-30');

function controlledPromise() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function broker(context, outputDir) {
  const connection = await createConnection(
    {
      webmcp: false,
      outputDir,
      ignoreRoots: true,
      timeouts: { action: 5000, navigation: 10000, settle: 0 },
    },
    async () => context,
  );
  const pending = new Map();
  let sequence = 0;
  let paused = false;
  let admissions = 0;
  // Minimal implementation of the public MCP Transport contract.
  const transport = {
    async start() {},
    async close() {
      transport.onclose?.();
    },
    async send(message) {
      if (!('id' in message)) return;
      const entry = pending.get(message.id);
      if (!entry) throw new Error('Unexpected response');
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if ('error' in message) entry.reject(new Error(message.error.message));
      else entry.resolve(message.result);
    },
  };
  await connection.connect(transport);
  function request(method, params = {}) {
    if (paused) return Promise.reject(new Error('Browser admission paused'));
    const id = ++sequence;
    admissions++;
    const completion = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        paused = true;
        reject(new Error('Uncertain browser operation: spike deadline exceeded'));
      }, 15000).unref();
      pending.set(id, { resolve, reject, timer });
      transport.onmessage({ jsonrpc: '2.0', id, method, params });
    });
    pending.get(id).completion = completion;
    return completion;
  }
  await request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'matato-disposable-spike', version: '1' },
  });
  transport.onmessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
  return {
    request,
    call: (name, args = {}) => request('tools/call', { name, arguments: args }),
    async take() {
      paused = true;
      await Promise.all([...pending.values()].map((entry) => entry.completion));
    },
    resume() {
      paused = false;
    },
    admissions: () => admissions,
    close: () => connection.close(),
  };
}

const root = await mkdtemp(join(tmpdir(), 'matato-browser-mcp-spike-'));
const contexts = [];
const brokers = [];
const held = controlledPromise();
const release = controlledPromise();
const unsafeHeld = controlledPromise();
const unsafeRelease = controlledPromise();
const fixture = createServer(async (request, response) => {
  if (request.url === '/held') {
    held.resolve();
    await release.promise;
  }
  if (request.url === '/unsafe-release') {
    unsafeHeld.resolve();
    await unsafeRelease.promise;
  }
  const marker = request.url === '/two' ? 'session-two-marker' : 'session-one-marker';
  response.setHeader('Content-Type', 'text/html');
  response.end(`<!doctype html><title>${marker}</title><h1>${marker}</h1>
    <button style="position:absolute;left:100px;top:100px;width:120px;height:50px"
      onclick="document.querySelector('h1').textContent='coordinate-hit'">Hit</button>
    <a href="/popup" target="_blank">Popup</a>`);
});
await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${fixture.address().port}`;
const observations = { versions, browser: null };
try {
  for (let index = 0; index < 2; index++) {
    const context = await chromium.launchPersistentContext(join(root, `profile-${index}`), {
      executablePath: '/usr/bin/chromium',
      chromiumSandbox: true,
      headless: true,
      viewport: { width: 1280, height: 720 },
      deviceScaleFactor: 1,
      timeout: 15000,
    });
    contexts.push(context);
    brokers.push(await broker(context, join(root, `artifacts-${index}`)));
  }
  const page = contexts[0].pages()[0];
  await page.goto('chrome://sandbox');
  observations.sandbox = await page.locator('body').innerText();
  assert.match(observations.sandbox, /adequately sandboxed/);
  observations.browser = contexts[0].browser()?.version() ?? 'persistent-context';
  for (let index = 0; index < 2; index++) {
    const result = await brokers[index].call('browser_navigate', {
      url: `${origin}/${index ? 'two' : 'one'}`,
    });
    assert.equal(result.isError, undefined, JSON.stringify(result));
    assert.match(JSON.stringify(result), new RegExp(`session-${index ? 'two' : 'one'}-marker`));
    await contexts[index].addCookies([{ name: 'isolation', value: String(index), url: origin }]);
  }
  assert.equal((await contexts[0].cookies())[0].value, '0');
  assert.equal((await contexts[1].cookies())[0].value, '1');
  const cdp = await contexts[0].newCDPSession(page);
  const target = await cdp.send('Target.getTargetInfo');
  const screenshot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 60 });
  assert(Buffer.from(screenshot.data, 'base64').length > 1000);
  observations.sameTarget = {
    marker: await page.title(),
    targetId: target.targetInfo.targetId,
    urlMatches: target.targetInfo.url === `${origin}/one`,
    screenshotBytes: Buffer.from(screenshot.data, 'base64').length,
  };
  assert.equal(observations.sameTarget.urlMatches, true);

  const frameArrived = controlledPromise();
  let frames = 0;
  let acknowledgements = 0;
  let firstFrameMs;
  const captureStartedAt = performance.now();
  cdp.on('Page.screencastFrame', async (frame) => {
    frames++;
    // Always ACK, including frames that a bounded viewer would drop.
    await cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId });
    acknowledgements++;
    firstFrameMs ??= performance.now() - captureStartedAt;
    frameArrived.resolve();
  });
  await cdp.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 60,
    maxWidth: 1280,
    maxHeight: 720,
  });
  await Promise.race([
    frameArrived.promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error('No screencast frame')), 5000).unref(),
    ),
  ]);
  await cdp.send('Page.stopScreencast');
  observations.frames = { received: frames, acknowledged: acknowledgements, firstFrameMs };
  assert.equal(frames, acknowledgements);

  const tools = (await brokers[0].request('tools/list')).tools;
  const navigation = brokers[0].call('browser_navigate', { url: `${origin}/held` });
  await held.promise;
  let granted = false;
  const takeover = brokers[0].take().then(() => {
    granted = true;
  });
  await Promise.resolve();
  assert.equal(granted, false);
  const admissions = brokers[0].admissions();
  for (const tool of tools) await assert.rejects(brokers[0].call(tool.name), /admission paused/);
  await assert.rejects(brokers[0].request('tools/list'), /admission paused/);
  assert.equal(brokers[0].admissions(), admissions);
  assert.equal(granted, false);
  release.resolve();
  const mutation = await navigation;
  assert.equal(mutation.isError, undefined, JSON.stringify(mutation));
  await takeover;
  assert.equal(granted, true);
  observations.gate = {
    allToolsRejectedWhilePaused: tools.length,
    readsIncluded: tools.some((t) => t.name === 'browser_snapshot'),
    screenshotsIncluded: tools.some((t) => t.name === 'browser_take_screenshot'),
    activeNavigationDrained: true,
  };

  // A CSS viewport point is panelOffset + browserPoint * scale, not device pixels.
  const scale = 0.5;
  const offset = { x: 24, y: 40 };
  const panelPoint = { x: offset.x + 160 * scale, y: offset.y + 125 * scale };
  const mapped = { x: (panelPoint.x - offset.x) / scale, y: (panelPoint.y - offset.y) / scale };
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    ...mapped,
    button: 'left',
    clickCount: 1,
  });
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    ...mapped,
    button: 'left',
    clickCount: 1,
  });
  assert.equal(await page.locator('h1').innerText(), 'coordinate-hit');
  observations.viewport = { width: 1280, height: 720, deviceScaleFactor: 1, mappedHit: true };
  brokers[0].resume();
  assert.match(JSON.stringify(await brokers[0].call('browser_snapshot')), /coordinate-hit/);

  const popupEvent = once(contexts[0], 'page');
  await brokers[0].call('browser_click', { target: 'a' });
  const [popup] = await popupEvent;
  await popup.waitForLoadState();
  const popupCdp = await contexts[0].newCDPSession(popup);
  const popupTarget = (await popupCdp.send('Target.getTargetInfo')).targetInfo;
  assert.notEqual(popupTarget.targetId, target.targetInfo.targetId);
  const tabs = await brokers[0].call('browser_tabs', { action: 'list' });
  assert.match(JSON.stringify(tabs), /popup/);
  observations.popup = { separateTarget: true, listedByMcp: true };

  // A response-boundary gate alone is NOT safe with core's RCE-equivalent tool.
  // Use only the owned fixture and a disposable DOM mutation.
  const unsafe = await brokers[0].call('browser_run_code_unsafe', {
    code: `async (page) => { fetch('${origin}/unsafe-release').then(() => page.evaluate(() => { document.body.dataset.late = 'unsafe-after-drain'; })); return 'scheduled'; }`,
  });
  assert.equal(unsafe.isError, undefined, JSON.stringify(unsafe));
  await unsafeHeld.promise;
  await brokers[0].take();
  for (const tab of contexts[0].pages()) {
    assert.equal(await tab.evaluate(() => document.body.dataset.late), undefined);
  }
  unsafeRelease.resolve();
  await Promise.any(
    contexts[0].pages().map((tab) =>
      tab.waitForFunction(() => document.body.dataset.late === 'unsafe-after-drain', null, {
        timeout: 5000,
      }),
    ),
  );
  observations.unsafeTool = {
    exposedByDefault: tools.some((t) => t.name === 'browser_run_code_unsafe'),
    mutationAfterDrain: true,
    implication:
      'Must deny unsafe code tools; fencing only MCP responses does not drain detached automation.',
  };
  console.log(JSON.stringify(observations, null, 2));
} finally {
  release.resolve();
  unsafeRelease.resolve();
  const brokerCleanup = await Promise.allSettled(brokers.map((entry) => entry.close()));
  const contextCleanup = await Promise.allSettled(contexts.map((context) => context.close()));
  fixture.closeAllConnections();
  await new Promise((resolve) => fixture.close(resolve));
  const live = execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' })
    .split('\n')
    .filter((line) => line.includes(root));
  assert.deepEqual(live, [], 'Owned browser processes must exit before removing profiles');
  assert.equal(
    [...brokerCleanup, ...contextCleanup].every((result) => result.status === 'fulfilled'),
    true,
  );
  await rm(root, { recursive: true, force: true });
  await assert.rejects(stat(root), { code: 'ENOENT' });
  console.log(
    JSON.stringify({
      cleanup: {
        ownedProfilesRemoved: true,
        fixtureClosed: !fixture.listening,
        remainingOwnedProcesses: live.length,
      },
    }),
  );
}
