import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { chromium, type BrowserContext } from 'playwright';
import { afterEach, beforeEach, expect, test } from 'vitest';

import { createRestrictedMcp, type RestrictedMcp } from '../../src/browser/mcp.ts';
import { BrowserAdmission, type BrowserScope } from '../../src/domain/browser/index.ts';
import type { JsonObject, JsonValue } from '../../src/domain/sessions/index.ts';

function held() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function text(result: JsonValue): string {
  if (
    !result ||
    typeof result !== 'object' ||
    Array.isArray(result) ||
    !Array.isArray(result.content)
  )
    throw new Error('Invalid MCP content');
  return result.content
    .map((part) =>
      part && typeof part === 'object' && !Array.isArray(part) && typeof part.text === 'string'
        ? part.text
        : '',
    )
    .join('\n');
}

function ref(result: JsonValue, role: string): string {
  const match = text(result).match(new RegExp(`${role}[^\\n]*\\[ref=((?:f[0-9]+)?e[0-9]+)\\]`));
  if (!match) throw new Error(`Missing ${role} reference: ${text(result)}`);
  return match[1];
}

function names(result: JsonValue): Array<string> {
  if (
    !result ||
    typeof result !== 'object' ||
    Array.isArray(result) ||
    !Array.isArray(result.tools)
  )
    throw new Error('Invalid MCP tools');
  return result.tools.map((entry) => {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      typeof entry.name !== 'string'
    )
      throw new Error('Invalid MCP tool');
    return entry.name;
  });
}

const scope: BrowserScope = {
  workspaceId: 'fixture',
  sessionId: 'one',
  generation: 'g1',
  browserId: 'b1',
};
const controller = { ...scope, controllerId: 'human', targetId: 'owned-target' };
const contexts: Array<BrowserContext> = [];
const brokers: Array<RestrictedMcp> = [];
let root: string;
let origin: string;
let heldNavigation = held();
let releaseNavigation = held();
let pageScript = held();
let releasePageScript = held();
const requests = new Map<string, number>();

const server = createServer(async (request, response) => {
  const path = request.url ?? '/';
  requests.set(path, (requests.get(path) ?? 0) + 1);
  if (path === '/held') {
    heldNavigation.resolve();
    await releaseNavigation.promise;
  }
  if (path === '/page-release') {
    pageScript.resolve();
    await releasePageScript.promise;
  }
  const marker = path === '/two' ? 'marker-two' : 'marker-one';
  response.setHeader('Content-Type', 'text/html');
  if (path === '/one' || path === '/two')
    response.setHeader('Set-Cookie', `isolation=${marker}; SameSite=Strict`);
  response.end(`<!doctype html><title>${marker}</title><h1>${marker}</h1>
    <button onclick="document.querySelector('output').textContent='clicked'">Hit</button>
    <form onsubmit="event.preventDefault();document.querySelector('output').textContent='submitted'">
      <label>Name <input oninput="document.querySelector('output').textContent='typed'"></label>
    </form><output>initial</output><p id="script">waiting</p>
    <button onclick="alert('fixture dialog');document.querySelector('output').textContent='after-dialog'">Dialog</button>
    ${path === '/page-script' ? `<script>fetch('/page-release').then(() => document.querySelector('#script').textContent='page script finished')</script>` : ''}`);
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'matato-restricted-mcp-'));
  requests.clear();
  heldNavigation = held();
  releaseNavigation = held();
  pageScript = held();
  releasePageScript = held();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture port');
  origin = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  releaseNavigation.resolve();
  releasePageScript.resolve();
  const brokerCleanup = await Promise.allSettled(brokers.splice(0).map((broker) => broker.close()));
  const contextCleanup = await Promise.allSettled(
    contexts.splice(0).map((context) => context.close()),
  );
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  const processes = await promisify(execFile)('ps', ['-eo', 'pid=,args=']);
  expect(processes.stdout.split('\n').filter((line) => line.includes(root))).toEqual([]);
  expect([...brokerCleanup, ...contextCleanup].every((entry) => entry.status === 'fulfilled')).toBe(
    true,
  );
  await rm(root, { recursive: true, force: true });
});

async function open() {
  const owned = await mkdtemp(join(root, 'browser-'));
  const home = join(owned, 'home');
  await mkdir(home);
  const context = await chromium.launchPersistentContext(join(owned, 'profile'), {
    executablePath: '/usr/bin/chromium',
    chromiumSandbox: true,
    headless: true,
    acceptDownloads: false,
    viewport: { width: 800, height: 600 },
    env: { ...process.env, HOME: home, XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home },
  });
  contexts.push(context);
  const outputDir = join(owned, 'output');
  const broker = await createRestrictedMcp(context, outputDir);
  brokers.push(broker);
  return { context, broker, page: context.pages()[0], outputDir };
}

test('direct unsafe calls and every unsupported input are denied without execution; contexts stay isolated', async () => {
  const one = await open();
  const two = await open();
  await one.page.goto('chrome://sandbox');
  expect(await one.page.locator('body').innerText()).toMatch(/adequately sandboxed/);
  expect(text(await one.broker.call('browser_navigate', { url: `${origin}/one` }))).toContain(
    'marker-one',
  );
  expect(text(await two.broker.call('browser_navigate', { url: `${origin}/two` }))).toContain(
    'marker-two',
  );

  for (const name of [
    'browser_run_code_unsafe',
    'browser_evaluate',
    'browser_close',
    'browser_route',
    'browser_unknown',
    'browser_keydown',
    'browser_wait_for',
    'browser_handle_dialog',
    'browser_file_upload',
    'browser_call_webmcp_tool',
  ]) {
    await expect(
      one.broker.call(name, {
        code: `async(page)=>{fetch('${origin}/unsafe');await page.evaluate(()=>document.body.dataset.unsafe='yes')}`,
        function: '() => document.body.dataset.unsafe="yes"',
      }),
    ).rejects.toThrow(/denied/);
  }
  const denied: Array<[string, JsonObject]> = [
    ['browser_navigate', { url: 'javascript:document.body.dataset.unsafe="yes"' }],
    ['browser_navigate', { url: 'file:///etc/passwd' }],
    ['browser_navigate', { url: 'data:text/html,unsafe' }],
    ['browser_navigate', { url: 'about:blank\n' }],
    ['browser_navigate', { url: 'http://[' }],
    ['browser_navigate', { url: `${origin}/one`, _meta: { cwd: '/' } }],
    ['browser_snapshot', { target: 'body' }],
    ['browser_snapshot', { filename: '/tmp/escape' }],
    ['browser_take_screenshot', { target: 'body' }],
    ['browser_take_screenshot', { filename: '/tmp/escape' }],
    ['browser_take_screenshot', { fullPage: true }],
    ['browser_type', { target: 'e1', text: 'text', slowly: true }],
    ['browser_click', { target: 'e1', modifiers: ['Shift'] }],
    ['browser_press_key', { key: 'Control' }],
    ['browser_press_key', { key: 'Control+Shift+J' }],
    ['browser_tabs', { action: 'new', isolatedContext: 'other', url: `${origin}/unsafe` }],
    ['browser_tabs', { action: 'list', index: 0 }],
    ['browser_tabs', { action: 'select' }],
  ];
  for (const target of [
    'button',
    'e1\n',
    'css=button',
    'e1 >> internal:control=enter-frame',
    `getByRole('button').evaluate(() => document.body.dataset.unsafe='yes')`,
    `(() => { fetch('${origin}/unsafe'); return 'button'; })()`,
  ]) {
    denied.push(['browser_click', { target }], ['browser_type', { target, text: 'unsafe' }]);
  }
  for (const [name, args] of denied)
    await expect(one.broker.call(name, args)).rejects.toThrow(/denied/);

  expect(requests.has('/unsafe')).toBe(false);
  expect(await one.page.getAttribute('body', 'data-unsafe')).toBeNull();
  expect((await one.context.cookies()).find((cookie) => cookie.name === 'isolation')?.value).toBe(
    'marker-one',
  );
  expect((await two.context.cookies()).find((cookie) => cookie.name === 'isolation')?.value).toBe(
    'marker-two',
  );
  expect(text(await one.broker.call('browser_snapshot'))).not.toContain('marker-two');
  expect(text(await two.broker.call('browser_snapshot'))).not.toContain('marker-one');
}, 20000);

test('all advertised tools drain before grant and cannot retain bot automation; page scripts may continue', async () => {
  const { broker, page, outputDir } = await open();
  const admission = new BrowserAdmission(scope, async () => {});
  const call = (name: string, args: JsonValue = {}) =>
    admission.run(scope, () => broker.call(name, args));
  const advertised = names(await admission.run(scope, () => broker.list()));
  await call('browser_navigate', { url: `${origin}/page-script` });
  const snapshot = await call('browser_snapshot');
  await pageScript.promise;
  const hit = ref(snapshot, 'button "Hit"');
  const field = ref(snapshot, 'textbox "Name"');
  await call('browser_click', { target: hit });
  expect(await page.locator('output').innerText()).toBe('clicked');
  await call('browser_type', { target: field, text: 'fixture text', submit: true });
  expect(await page.locator('output').innerText()).toBe('submitted');
  await call('browser_press_key', { key: 'Escape' });
  await call('browser_tabs', { action: 'list' });
  await call('browser_tabs', { action: 'select', index: 0 });
  expect(text(await call('browser_snapshot'))).toContain('fixture text');
  const image = await call('browser_take_screenshot');
  expect(JSON.stringify(image)).toContain('"type":"image"');
  expect(advertised.sort()).toEqual([
    'browser_click',
    'browser_navigate',
    'browser_press_key',
    'browser_snapshot',
    'browser_tabs',
    'browser_take_screenshot',
    'browser_type',
  ]);
  await admission.take(controller);
  await page.evaluate(() => console.error('SYNTHETIC_PRIVATE_INPUT_DO_NOT_RETAIN'));

  for (const name of [
    ...advertised,
    'browser_evaluate',
    'browser_run_code_unsafe',
    'unadvertised',
  ]) {
    await expect(call(name)).rejects.toThrow(/paused/);
  }
  await expect(admission.run(scope, () => broker.list())).rejects.toThrow(/paused/);
  releasePageScript.resolve();
  await expect.poll(() => page.locator('#script').innerText()).toBe('page script finished');
  expect(await page.locator('input').inputValue()).toBe('fixture text');
  expect(await page.locator('output').innerText()).toBe('submitted');
  await admission.disconnect(controller);
  await expect(call('browser_snapshot')).rejects.toThrow(/paused/);
  expect(text(await admission.return(controller, () => broker.call('browser_snapshot')))).toContain(
    'page script finished',
  );
  expect(text(await call('browser_snapshot'))).toContain('fixture text');
  expect(await readdir(outputDir)).toEqual([]);
}, 15000);

test('a held real navigation fences all discovery, reads, screenshots and direct calls until it drains', async () => {
  const { broker, page } = await open();
  const admission = new BrowserAdmission(scope, async () => {});
  const advertised = names(await admission.run(scope, () => broker.list()));
  const navigating = admission.run(scope, () =>
    broker.call('browser_navigate', { url: `${origin}/held` }),
  );
  await heldNavigation.promise;
  let granted = false;
  const taking = admission.take(controller).then(() => {
    granted = true;
  });

  expect(admission.state).toBe('draining');
  for (const name of [
    ...advertised,
    'browser_evaluate',
    'browser_run_code_unsafe',
    'unadvertised',
  ]) {
    await expect(admission.run(scope, () => broker.call(name))).rejects.toThrow(/paused/);
  }
  await expect(admission.run(scope, () => broker.list())).rejects.toThrow(/paused/);
  expect(granted).toBe(false);
  expect(requests.get('/held')).toBe(1);

  releaseNavigation.resolve();
  expect(text(await navigating)).toContain('marker-one');
  await taking;
  expect(granted).toBe(true);
  expect(await page.title()).toBe('marker-one');
  expect(requests.get('/held')).toBe(1);
  await broker.close();
  expect(await page.title()).toBe('marker-one');
  await expect(broker.call('browser_snapshot')).rejects.toThrow(/closed/);
  await expect(broker.list()).rejects.toThrow(/closed/);
}, 15000);

test('MCP modal races are uncertainty, not safe completion or permission to grant human input', async () => {
  const { broker, page } = await open();
  const admission = new BrowserAdmission(scope, async () => {});
  await admission.run(scope, () => broker.call('browser_navigate', { url: `${origin}/one` }));
  const snapshot = await admission.run(scope, () => broker.call('browser_snapshot'));
  const dialogTarget = ref(snapshot, 'button "Dialog"');
  const dialogShown = page.waitForEvent('dialog');
  const clicking = admission.run(scope, () =>
    broker.call('browser_click', { target: dialogTarget }),
  );
  const rejected = expect(clicking).rejects.toThrow(/Uncertain/);
  const dialog = await dialogShown;
  await rejected;

  expect(admission.state).toBe('uncertain');
  await expect(admission.take(controller)).rejects.toThrow(/unavailable/);
  await expect(broker.list()).rejects.toThrow(/uncertain/);
  await expect(broker.call('browser_snapshot')).rejects.toThrow(/uncertain/);
  await expect(broker.detach()).rejects.toThrow(/uncertain/);
  await dialog.dismiss();
  await expect.poll(() => page.locator('output').innerText()).toBe('after-dialog');
  await expect(broker.detach()).rejects.toThrow(/uncertain/);
  expect(admission.state).toBe('uncertain');
  expect(requests.get('/one')).toBe(1);
}, 15000);
