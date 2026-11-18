import { once, type EventEmitter } from 'node:events';
import { chmod, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { connect, isIP, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Page } from 'playwright';
import { afterEach, expect, test } from 'vitest';

import { ManagedBrowserDriver } from '../../src/browser/driver.ts';
import type { EgressGateway } from '../../src/browser/egress.ts';
import type { EgressAddress, EgressNetwork } from '../../src/browser/egressNetwork.ts';
import { startGateway } from '../../src/browser/egressServer.ts';
import { createRestrictedMcp, type RestrictedMcp } from '../../src/browser/mcp.ts';
import { createSandboxBrowser, type SandboxBrowser } from '../../src/browser/sandboxBrowser.ts';
import { BrowserAdmission, type BrowserScope } from '../../src/domain/browser/index.ts';
import type { JsonValue } from '../../src/domain/sessions/index.ts';

const publicIp = '93.184.216.34';
const ingressIp = '93.184.216.35';
const publicOrigin = 'http://public.fixture.invalid';
const cleanups: Array<() => Promise<void>> = [];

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
  if (!match) throw new Error(`Missing fixture ref for ${role}`);
  return match[1];
}

function html(marker: string): string {
  return `<!doctype html><title>${marker}</title><h1>${marker}</h1>
    <button onclick="document.querySelector('output').textContent='clicked'">Hit</button>
    <form onsubmit="event.preventDefault();document.querySelector('output').textContent='submitted'">
      <label>Name <input></label></form><output>initial</output>
    <a href="/held">Held navigation</a>
    <script>console.error('SYNTHETIC_BOT_CONSOLE');setTimeout(() => {throw Error('SYNTHETIC_BOT_ERROR')},0)</script>`;
}

function observerCounts(page: Page): Array<number> {
  const emitter = page as Page & Pick<EventEmitter, 'listenerCount'>;
  return ['console', 'pageerror', 'request', 'response', 'requestfailed', 'dialogclosed'].map(
    (event) => emitter.listenerCount(event),
  );
}

async function listen(server: Server, sockets: Set<Socket>): Promise<number> {
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing owned fixture port');
  return address.port;
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'integrated-security-'));
  const sockets = new Set<Socket>();
  const requests = new Map<string, number>();
  const answers = new Map<string, string>([
    ['public.fixture.invalid', publicIp],
    ['app.fixture.invalid', ingressIp],
    ['changing.fixture.invalid', publicIp],
  ]);
  const lookups: Array<string> = [];
  const dials: Array<EgressAddress> = [];
  const heldNavigation = held();
  const releaseNavigation = held();
  let hostHits = 0;
  let redirect = '';
  const origin = createServer(async (request, response) => {
    const path = request.url ?? '/';
    requests.set(path, (requests.get(path) ?? 0) + 1);
    if (path === '/held') {
      heldNavigation.resolve();
      await releaseNavigation.promise;
    }
    if (path === '/redirect') {
      response.writeHead(302, { Location: redirect }).end();
      return;
    }
    const marker = path === '/two' ? 'marker-two' : 'marker-one';
    if (path === '/one' || path === '/two')
      response.setHeader('Set-Cookie', `isolation=${marker}; SameSite=Strict`);
    response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    response.end(html(marker));
  });
  const host = createServer((_request, response) => {
    hostHits++;
    response.end('OWNED_HOST_ONLY');
  });
  host.on('upgrade', (_request, socket) => {
    hostHits++;
    socket.destroy();
  });
  const originPort = await listen(origin, sockets);
  const hostPort = await listen(host, sockets);
  cleanups.push(async () => {
    releaseNavigation.resolve();
    for (const socket of sockets) socket.destroy();
    await Promise.all(
      [origin, host].map(
        (server) =>
          new Promise<void>((done, reject) =>
            server.close((error) => (error ? reject(error) : done())),
          ),
      ),
    );
    await chmod(root, 0o700);
    await rm(root, { recursive: true, force: true });
  });
  const network: EgressNetwork = {
    async resolve(hostname, signal) {
      signal.throwIfAborted();
      lookups.push(hostname);
      const address = isIP(hostname) ? hostname : answers.get(hostname);
      return address ? [{ address, family: isIP(address) === 6 ? 6 : 4 }] : [];
    },
    connect(address) {
      dials.push(address);
      // Synthetic approved public IPs can dial only these two owned fixture ports.
      return connect({
        host: '127.0.0.1',
        port: address.address === publicIp ? originPort : hostPort,
      });
    },
    interfaceAddresses: () => ['127.0.0.1', '::1'],
  };
  const socketPath = join(root, 'gateway.sock');
  const gateway: EgressGateway = await startGateway(
    { socketPath, deniedHosts: ['app.fixture.invalid'] },
    network,
  );
  cleanups.push(gateway.close);
  return {
    root,
    socketPath,
    gateway,
    requests,
    answers,
    lookups,
    dials,
    heldNavigation,
    releaseNavigation,
    hostUrl: `http://127.0.0.1:${hostPort}`,
    hostHits: () => hostHits,
    redirectTo: (url: string) => {
      redirect = url;
    },
  };
}

async function browser(socketPath: string): Promise<SandboxBrowser> {
  const result = await createSandboxBrowser({ gatewaySocket: socketPath });
  cleanups.push(async () => {
    await result.close();
    expect(result.context.browser()?.isConnected()).toBe(false);
    expect(result.context.pages()).toEqual([]);
  });
  return result;
}

async function broker(browser: SandboxBrowser, outputDir: string): Promise<RestrictedMcp> {
  const result = await createRestrictedMcp(browser.context, outputDir);
  cleanups.push(async () => {
    await result.close();
    await chmod(outputDir, 0o700);
  });
  return result;
}

afterEach(async () => {
  const results = [];
  for (const close of cleanups.splice(0).reverse()) {
    try {
      await close();
    } catch (error) {
      results.push(error);
    }
  }
  expect(results).toEqual([]);
});

async function isolatedSessions() {
  const bed = await fixture();
  const one = await browser(bed.socketPath);
  const two = await browser(bed.socketPath);
  const page = one.context.pages()[0]!;
  const otherPage = two.context.pages()[0]!;
  const outputDir = join(bed.root, 'output-one');
  const observerBaseline = observerCounts(page);
  const bot = { mcp: await broker(one, outputDir) };
  const { mcp } = bot;
  const otherMcp = await broker(two, join(bed.root, 'output-two'));
  const scope: BrowserScope = {
    workspaceId: 'owned',
    sessionId: 'one',
    generation: 'g1',
    browserId: 'b1',
  };
  const admission = new BrowserAdmission(scope, async () => {});
  const otherScope = { ...scope, sessionId: 'two', browserId: 'b2' };
  const otherAdmission = new BrowserAdmission(otherScope, async () => {});
  const call = (name: string, args: JsonValue = {}) =>
    admission.run(scope, () => bot.mcp.call(name, args));

  for (const [name, args] of [
    ['browser_evaluate', { function: '() => document.body.remove()' }],
    ['browser_run_code_unsafe', { code: 'await page.context().cookies()' }],
    ['browser_click', { target: "getByRole('button')" }],
    ['browser_take_screenshot', { filename: join(bed.root, 'leak.jpg') }],
  ] as const)
    await expect(mcp.call(name, args)).rejects.toThrow(/denied/);
  expect(text(await call('browser_navigate', { url: `${publicOrigin}/one` }))).toContain(
    'marker-one',
  );
  expect(
    text(
      await otherAdmission.run(otherScope, () =>
        otherMcp.call('browser_navigate', { url: `${publicOrigin}/two` }),
      ),
    ),
  ).toContain('marker-two');
  const cdp = await one.context.newCDPSession(page);
  const target = (await cdp.send('Target.getTargetInfo')).targetInfo;
  const controller = { ...scope, controllerId: 'human', targetId: target.targetId };
  expect(target.url).toBe(`${publicOrigin}/one`);
  expect(text(await call('browser_tabs', { action: 'list' }))).toContain(`${publicOrigin}/one`);
  expect(await page.title()).toBe('marker-one');
  expect((await one.context.cookies()).find((cookie) => cookie.name === 'isolation')?.value).toBe(
    'marker-one',
  );
  expect((await two.context.cookies()).find((cookie) => cookie.name === 'isolation')?.value).toBe(
    'marker-two',
  );
  await expect(admission.run(otherScope, () => mcp.list())).rejects.toThrow(/Stale/);
  await expect(otherAdmission.run(scope, () => otherMcp.list())).rejects.toThrow(/Stale/);

  return {
    bed,
    one,
    otherPage,
    outputDir,
    observerBaseline,
    bot,
    scope,
    admission,
    call,
    cdp,
    target,
    controller,
  };
}

test('real sandbox/MCP/gateway share target and isolated cookies; all seven tools fence human control without artifacts', async () => {
  const {
    bed,
    one,
    otherPage,
    outputDir,
    observerBaseline,
    bot,
    scope,
    admission,
    call,
    cdp,
    target,
    controller,
  } = await isolatedSessions();
  const page = one.context.pages()[0]!;
  const snapshot = await call('browser_snapshot');
  await call('browser_click', { target: ref(snapshot, 'button "Hit"') });
  expect(await page.locator('output').innerText()).toBe('clicked');
  await call('browser_type', {
    target: ref(snapshot, 'textbox "Name"'),
    text: 'owned bot input',
    submit: true,
  });
  expect(await page.locator('output').innerText()).toBe('submitted');
  await call('browser_press_key', { key: 'Escape' });
  await call('browser_tabs', { action: 'select', index: 0 });
  expect(JSON.stringify(await call('browser_take_screenshot'))).toContain('"type":"image"');
  expect((await stat(outputDir)).mode & 0o777).toBe(0o500);
  expect(await readdir(outputDir)).toEqual([]);

  const navigating = call('browser_click', {
    target: ref(await call('browser_snapshot'), 'link "Held navigation"'),
  });
  await bed.heldNavigation.promise;
  let granted = false;
  const taking = admission.take(controller).then(async () => {
    await bot.mcp.close();
    granted = true;
  });
  expect(admission.state).toBe('draining');
  for (const name of [
    'browser_navigate',
    'browser_snapshot',
    'browser_take_screenshot',
    'browser_click',
    'browser_type',
    'browser_press_key',
    'browser_tabs',
  ])
    await expect(call(name)).rejects.toThrow(/paused/);
  await expect(admission.run(scope, () => bot.mcp.list())).rejects.toThrow(/paused/);
  expect(granted).toBe(false);
  bed.releaseNavigation.resolve();
  await navigating;
  await taking;
  expect(granted).toBe(true);
  expect(bed.requests.get('/held')).toBe(1);
  expect(observerCounts(page)).toEqual(observerBaseline);
  expect(await page.title()).toBe('marker-one');
  expect((await cdp.send('Target.getTargetInfo')).targetInfo.targetId).toBe(target.targetId);
  await expect(bot.mcp.call('browser_snapshot')).rejects.toThrow(/closed/);

  await admission.input(controller, () =>
    page.getByRole('textbox').fill('SYNTHETIC_PRIVATE_INPUT'),
  );
  await admission.input(controller, () =>
    page.evaluate(() => {
      console.error('SYNTHETIC_PRIVATE_CONSOLE');
      setTimeout(() => {
        throw Error('SYNTHETIC_PRIVATE_ERROR');
      }, 0);
    }),
  );
  await expect
    .poll(async () =>
      (await page.pageErrors()).some((error) => error.message.includes('SYNTHETIC_PRIVATE_ERROR')),
    )
    .toBe(true);
  await admission.disconnect(controller);
  await expect(call('browser_snapshot')).rejects.toThrow(/paused/);
  const returned = await admission.return(controller, async () => {
    await page.goto(`${publicOrigin}/returned`);
    await page.clearConsoleMessages();
    await page.clearPageErrors();
    bot.mcp = await broker(one, outputDir);
    return bot.mcp.call('browser_snapshot');
  });
  expect(text(returned)).toContain('marker-one');
  expect(JSON.stringify(returned)).not.toContain('SYNTHETIC_PRIVATE');
  expect(text(await call('browser_snapshot'))).not.toContain('marker-two');
  expect(await otherPage.title()).toBe('marker-two');
  expect(await readdir(outputDir)).toEqual([]);
  expect(await readdir(join(bed.root, 'output-two'))).toEqual([]);
  await admission.revoke();
  await expect(call('browser_snapshot')).rejects.toThrow(/revoked/);
  await cdp.detach();
}, 45000);

async function driverSession() {
  const bed = await fixture();
  const owned = await browser(bed.socketPath);
  const page = owned.context.pages()[0]!;
  const outputDir = join(bed.root, 'driver-output');
  const observerBaseline = observerCounts(page);
  const driver = new ManagedBrowserDriver(owned.context, outputDir, owned.close, () => {});
  cleanups.push(async () => {
    await driver.close();
    await chmod(outputDir, 0o700);
  });
  await driver.initialize();
  const scope = { workspaceId: 'owned', sessionId: 'driver', generation: 'g1', browserId: 'b1' };
  const admission = new BrowserAdmission(scope, (controller) =>
    driver.releaseInputs(controller.targetId),
  );
  const call = (name: string, args: JsonValue = {}) =>
    admission.run(scope, () => driver.call(name, args));
  await call('browser_navigate', { url: `${publicOrigin}/one` });
  const target = (await driver.tabs())[0]!;
  const cdp = await owned.context.newCDPSession(page);
  expect(target.targetId).toBe((await cdp.send('Target.getTargetInfo')).targetInfo.targetId);
  await cdp.detach();
  const controller = { ...scope, controllerId: 'human', targetId: target.targetId };
  return {
    bed,
    owned,
    page,
    driver,
    admission,
    call,
    target,
    controller,
    outputDir,
    observerBaseline,
  };
}

test('production detach is a completed observer-removal boundary before granting human input', async () => {
  const { page, driver, admission, call, controller, outputDir, observerBaseline } =
    await driverSession();
  await admission.take(controller);
  await driver.detachBot();

  expect(observerCounts(page)).toEqual(observerBaseline);
  expect(page.isClosed()).toBe(false);
  expect(page.context().browser()?.isConnected()).toBe(true);
  for (const name of ['browser_snapshot', 'browser_take_screenshot']) {
    await expect(call(name)).rejects.toThrow(/paused/);
    await expect(driver.call(name, {})).rejects.toThrow(/detached/);
  }
  expect(() => driver.list()).toThrow(/detached/);
  expect(await readdir(outputDir)).toEqual([]);
}, 20000);

test('production refresh clears human console buffers and reattaches the same bot target', async () => {
  const {
    owned,
    page: originalPage,
    driver,
    admission,
    call,
    controller: initialController,
    outputDir,
    observerBaseline,
  } = await driverSession();
  const page = await owned.context.newPage();
  await page.goto(`${publicOrigin}/two`);
  await call('browser_tabs', { action: 'select', index: 1 });
  const target = (await driver.tabs())[1]!;
  const controller = { ...initialController, targetId: target.targetId };
  await admission.take(controller);
  await driver.detachBot();
  expect(observerCounts(page)).toEqual(observerBaseline);
  await expect(call('browser_take_screenshot')).rejects.toThrow(/paused/);
  await expect(driver.call('browser_snapshot', {})).rejects.toThrow(/detached/);
  await admission.input(controller, () => page.getByRole('textbox').focus());
  await admission.input(controller, () =>
    driver.input(target.targetId, { kind: 'text', text: 'OWNED_HUMAN_INPUT' }),
  );
  expect(await page.getByRole('textbox').inputValue()).toBe('OWNED_HUMAN_INPUT');
  await page.evaluate(() => {
    console.error('HUMAN_CONSOLE_ONLY');
    setTimeout(() => {
      throw Error('HUMAN_PAGEERROR_ONLY');
    }, 0);
  });
  await expect
    .poll(async () =>
      (await page.pageErrors()).some((error) => error.message.includes('HUMAN_PAGEERROR_ONLY')),
    )
    .toBe(true);
  // The human removes the credential field value; refresh must also clear passive console buffers.
  await admission.input(controller, () => page.getByRole('textbox').fill(''));
  await admission.disconnect(controller);
  await originalPage.bringToFront();
  await expect(call('browser_snapshot')).rejects.toThrow(/paused/);
  await admission.return(controller, () => driver.refreshBot());

  const snapshot = await call('browser_snapshot');
  expect(text(snapshot)).toContain('- Page Title: marker-two');
  expect((await driver.tabs())[1]!.targetId).toBe(target.targetId);
  await call('browser_type', {
    target: ref(snapshot, 'textbox "Name"'),
    text: 'RETURNED_BOT_INPUT',
  });
  expect(await page.getByRole('textbox').inputValue()).toBe('RETURNED_BOT_INPUT');
  expect(await originalPage.getByRole('textbox').inputValue()).toBe('');
  expect(JSON.stringify(snapshot)).not.toMatch(
    /HUMAN_CONSOLE_ONLY|HUMAN_PAGEERROR_ONLY|OWNED_HUMAN_INPUT/,
  );
  expect(
    (await page.consoleMessages()).some((message) => message.text().includes('HUMAN_CONSOLE_ONLY')),
  ).toBe(false);
  expect(
    (await page.pageErrors()).some((error) => error.message.includes('HUMAN_PAGEERROR_ONLY')),
  ).toBe(false);
  expect(await readdir(outputDir)).toEqual([]);
  expect(JSON.stringify(await call('browser_take_screenshot'))).toContain('"type":"image"');
  expect(await readdir(outputDir)).toEqual([]);
  await admission.revoke();
}, 20000);

async function probe(page: Page, urls: Array<string>) {
  return page.evaluate(async (targets) => {
    const outcomes: Array<string> = [];
    for (const url of targets) {
      if (url.startsWith('ws')) {
        outcomes.push(
          await new Promise<string>((done) => {
            const socket = new WebSocket(url);
            const timer = setTimeout(() => {
              socket.close();
              done('timeout');
            }, 3000);
            socket.onerror = () => {
              clearTimeout(timer);
              socket.close();
              done('denied');
            };
            socket.onopen = () => {
              clearTimeout(timer);
              socket.close();
              done('opened');
            };
          }),
        );
      } else {
        outcomes.push(
          await fetch(url, { mode: 'no-cors', signal: AbortSignal.timeout(3000) }).then(
            () => 'resolved',
            () => 'denied',
          ),
        );
      }
    }
    return outcomes;
  }, urls);
}

test('real sandbox denies DNS-change redirects, subrequests and WebSockets; namespace bypass and dead gateway stay offline', async () => {
  const bed = await fixture();
  const owned = await browser(bed.socketPath);
  const page = owned.context.pages()[0]!;
  const mcp = await broker(owned, join(bed.root, 'output'));
  const scope = { workspaceId: 'owned', sessionId: 'network', generation: 'g1', browserId: 'b1' };
  const admission = new BrowserAdmission(scope, async () => {});
  expect(
    text(
      await admission.run(scope, () =>
        mcp.call('browser_navigate', { url: `${publicOrigin}/one` }),
      ),
    ),
  ).toContain('marker-one');
  expect((await page.goto('http://changing.fixture.invalid/initial'))?.status()).toBe(200);
  expect(bed.dials.some(({ address }) => address === publicIp)).toBe(true);
  bed.answers.set('changing.fixture.invalid', '127.0.0.1');
  const redirectPage = await owned.context.newPage();
  const before = bed.dials.length;
  bed.redirectTo('http://changing.fixture.invalid/redirected');
  await expect(redirectPage.goto(`${publicOrigin}/redirect`)).rejects.toThrow(
    /ERR_HTTP_RESPONSE_CODE_FAILURE/,
  );
  await redirectPage.close();
  expect(bed.dials).toHaveLength(before + 1);
  expect(
    bed.lookups.filter((hostname) => hostname === 'changing.fixture.invalid').length,
  ).toBeGreaterThanOrEqual(2);
  expect(bed.requests.has('/redirected')).toBe(false);

  await page.goto(`${publicOrigin}/one`);
  const subrequests = await probe(page, [
    'http://changing.fixture.invalid/subrequest',
    'http://app.fixture.invalid/control-plane',
    `${bed.hostUrl}/loopback`,
    'ws://changing.fixture.invalid/socket',
    `ws://${bed.hostUrl.slice('http://'.length)}/socket`,
    'wss://changing.fixture.invalid/secure-socket',
  ]);
  expect(subrequests).not.toContain('opened');
  expect(subrequests).not.toContain('timeout');
  expect(bed.hostHits()).toBe(0);
  expect(bed.requests.has('/subrequest')).toBe(false);
  expect(bed.requests.has('/control-plane')).toBe(false);
  // Deliberately replace the gateway proxy: the private network namespace still blocks the host.
  const bypass = await owned.context.browser()!.newContext({ proxy: { server: bed.hostUrl } });
  try {
    const direct = await bypass.newPage();
    await expect(direct.goto(`${bed.hostUrl}/direct`, { timeout: 5000 })).rejects.toThrow(
      /ERR_PROXY_CONNECTION_FAILED/,
    );
  } finally {
    await bypass.close();
  }
  expect(bed.hostHits()).toBe(0);

  await bed.gateway.close();
  const count = [...bed.requests.values()].reduce((total, value) => total + value, 0);
  const offline = await probe(page, [
    `${publicOrigin}/after-gateway-death`,
    `${bed.hostUrl}/after-gateway-death`,
  ]);
  expect(offline).toEqual(['denied', 'denied']);
  await expect(page.goto(`${publicOrigin}/dead-navigation`, { timeout: 5000 })).rejects.toThrow();
  expect([...bed.requests.values()].reduce((total, value) => total + value, 0)).toBe(count);
  expect(bed.hostHits()).toBe(0);
  await admission.revoke();
}, 30000);
