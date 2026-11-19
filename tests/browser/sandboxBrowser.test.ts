import { execFile } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { connect } from 'node:net';
import * as os from 'node:os';
import { dirname, join } from 'node:path';
import { type Duplex } from 'node:stream';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { afterEach, expect, test, vi } from 'vitest';

import { createSandboxBrowser, SandboxUnsupportedError } from '../../src/browser/sandboxBrowser.ts';
import { BrowserLaunchFailure } from '../../src/domain/browser/index.ts';
import { ProcessOwnership } from '../../src/pi/processOwnership.ts';

vi.mock('node:fs/promises', { spy: true });
vi.mock('node:os', { spy: true });

const execute = promisify(execFile);
const cleanups: Array<() => Promise<void>> = [];

async function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  if (!server.listening) return;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}

async function fixture() {
  const directory = await fs.mkdtemp(join(os.tmpdir(), "sandbox-fixture-'"));
  const socket = join(directory, 'gateway.sock');
  const decisions: Array<string> = [];
  let hostRequests = 0;
  const host = createServer((_request, response) => {
    hostRequests++;
    response.end('HOST_ONLY');
  });
  host.on('upgrade', (_request, socket) => {
    hostRequests++;
    socket.destroy();
  });
  host.listen(0, '::');
  await once(host, 'listening');
  const address = host.address();
  if (!address || typeof address === 'string') throw new Error('No fixture address');
  const hostUrl = `http://127.0.0.1:${address.port}`;
  expect(await (await fetch(hostUrl)).text()).toBe('HOST_ONLY');
  hostRequests = 0;

  const gateway = createServer((request, response) => {
    const target = new URL(request.url ?? '/', 'http://invalid');
    decisions.push(`${request.method} ${target.origin}${target.pathname}`);
    if (target.hostname !== 'fixture.invalid' || target.protocol !== 'http:') {
      response.writeHead(403).end('DENIED');
      return;
    }
    if (target.pathname === '/redirect') {
      response.writeHead(302, { Location: `${hostUrl}/redirected` }).end();
      return;
    }
    if (target.pathname === '/upstream-failure') {
      request.socket.destroy();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    response.end(
      '<!doctype html><title>SANDBOX_FIXTURE</title><h1>SANDBOX_FIXTURE</h1><a href="/popup" target="_blank">Popup</a>',
    );
  });
  gateway.on('connect', (request, socket) => {
    decisions.push(`CONNECT ${request.url}`);
    socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
  });
  gateway.listen(socket);
  await once(gateway, 'listening');
  await fs.chmod(socket, 0o600);
  cleanups.push(async () => {
    await Promise.all([closeServer(gateway), closeServer(host)]);
    await fs.rm(directory, { recursive: true, force: true });
  });
  return {
    directory,
    socket,
    gateway,
    decisions,
    hostUrl,
    hostPort: address.port,
    hostRequests: () => hostRequests,
  };
}

async function browser(socket: string) {
  const result = await createSandboxBrowser({ gatewaySocket: socket });
  cleanups.push(result.close);
  return result;
}

async function ownedPids(directory: string): Promise<Array<number>> {
  const { stdout } = await execute('ps', ['-eo', 'pid=,args=']);
  const pids = new Set(
    stdout
      .split('\n')
      .filter((line) => line.includes(directory))
      .map((line) => Number(line.trim().split(/\s+/)[0])),
  );
  for (const pid of pids) {
    const children = await fs.readFile(`/proc/${pid}/task/${pid}/children`, 'utf8').catch(() => '');
    children
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .forEach((child) => pids.add(Number(child)));
  }
  return [...pids];
}

async function assertPrivateNamespaces(directory: string): Promise<void> {
  const { stdout } = await execute('ps', ['-eo', 'pid=,args=']);
  const command = stdout
    .split('\n')
    .find(
      (line) => line.includes(`--user-data-dir=${directory}/profile`) && !line.includes('bwrap'),
    );
  const pid = Number(command?.trim().split(/\s+/)[0]);
  expect(pid).toBeGreaterThan(0);
  expect(command).toContain('--remote-debugging-pipe');
  expect(command).not.toContain('--remote-debugging-port');
  for (const namespace of ['net', 'user', 'pid', 'ipc', 'mnt']) {
    expect(await fs.readlink(`/proc/${pid}/ns/${namespace}`)).not.toBe(
      await fs.readlink(`/proc/self/ns/${namespace}`),
    );
  }
  const interfaceNames = (devices: string) =>
    devices
      .split('\n')
      .filter((line) => line.includes(':'))
      .map((line) => line.split(':')[0]!.trim());
  // Compare with a fresh namespace because fallback devices vary with loaded kernel modules.
  const { stdout: baseline } = await execute('unshare', [
    '--user',
    '--map-root-user',
    '--net',
    '--',
    '/usr/bin/cat',
    '/proc/net/dev',
  ]);
  const names = interfaceNames(await fs.readFile(`/proc/${pid}/net/dev`, 'utf8'));
  expect(names).toContain('lo');
  expect(interfaceNames(baseline)).toEqual(expect.arrayContaining(names));
  expect((await fs.readFile(`/proc/${pid}/net/route`, 'utf8')).trim().split('\n')).toHaveLength(1);
  const ipv6Routes = await fs.readFile(`/proc/${pid}/net/ipv6_route`, 'utf8');
  expect(ipv6Routes.split('\n').filter((line) => line && !line.trimEnd().endsWith(' lo'))).toEqual(
    [],
  );
  expect(await fs.readdir(`/proc/${pid}/root/home`)).toEqual(['browser']);
  expect(await fs.readdir(`/proc/${pid}/root/run`)).toEqual(['gateway.sock']);
  expect(await fs.readFile(`/proc/${pid}/mountinfo`, 'utf8')).toMatch(/ \/tmp [^\n]* - tmpfs /);
}

async function assertReaped(pids: Array<number>): Promise<void> {
  for (const pid of pids) {
    await expect
      .poll(async () => {
        const status = await fs.readFile(`/proc/${pid}/status`, 'utf8').catch(() => '');
        return status === '';
      })
      .toBe(true);
  }
}

afterEach(async () => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  let failure: Error | undefined;
  for (const close of cleanups.splice(0).reverse()) {
    try {
      await close();
    } catch (error) {
      failure ??= error instanceof Error ? error : new Error('Fixture cleanup failed');
    }
  }
  if (failure) throw failure;
});

test('public Playwright context retains nested sandbox, private net, ephemeral cookies and owned cleanup', async () => {
  const bed = await fixture();
  const launch = vi.spyOn(chromium, 'launchPersistentContext');
  const first = await browser(bed.socket);
  const second = await browser(bed.socket);
  const directory = dirname(launch.mock.calls[0]![1]!.executablePath!);
  const secondDirectory = dirname(launch.mock.calls[1]![1]!.executablePath!);
  const wrapper = join(directory, 'launch.sh');
  expect((await fs.stat(wrapper)).mode & 0o777).toBe(0o700);
  expect(await fs.readdir(join(directory, 'profile'))).toEqual([]);

  const page = first.context.pages()[0]!;
  await page.goto('chrome://sandbox');
  const status = await page.locator('body').innerText();
  expect(status).toMatch(/Layer 1 Sandbox\s+Namespace/);
  expect(status).toMatch(/PID namespaces\s+Yes/);
  expect(status).toMatch(/Network namespaces\s+Yes/);
  expect(status).toMatch(/Seccomp-BPF sandbox\s+Yes/);
  const pids = await ownedPids(directory);
  expect(pids.length).toBeGreaterThan(3);
  await assertPrivateNamespaces(directory);

  await page.goto('http://fixture.invalid/one');
  await second.context.pages()[0]!.goto('http://fixture.invalid/two');
  await first.context.addCookies([
    { name: 'session', value: 'one', url: 'http://fixture.invalid' },
  ]);
  await second.context.addCookies([
    { name: 'session', value: 'two', url: 'http://fixture.invalid' },
  ]);
  expect((await first.context.cookies())[0]!.value).toBe('one');
  expect((await second.context.cookies())[0]!.value).toBe('two');
  expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([
    1280, 720, 1,
  ]);
  const cdp = await first.context.newCDPSession(page);
  expect((await cdp.send('Target.getTargetInfo')).targetInfo.url).toBe(
    'http://fixture.invalid/one',
  );
  expect((await page.screenshot()).length).toBeGreaterThan(1000);
  expect(await page.title()).toBe('SANDBOX_FIXTURE');
  const popupEvent = first.context.waitForEvent('page');
  await page.getByRole('link', { name: 'Popup' }).click();
  const popup = await popupEvent;
  await popup.waitForLoadState();
  expect(popup.context()).toBe(first.context);
  expect(popup.url()).toBe('http://fixture.invalid/popup');
  expect(bed.hostRequests()).toBe(0);

  const secondPids = await ownedPids(secondDirectory);
  vi.spyOn(first.context, 'close').mockRejectedValueOnce(
    new Error('browserContext.close: Target page, context or browser has been closed'),
  );
  await Promise.all([first.close(), second.close(), first.close()]);
  await assertReaped([...pids, ...secondPids]);
  await expect(fs.stat(directory)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(fs.stat(secondDirectory)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await fs.stat(bed.socket)).toBeDefined();
}, 60_000);

test('host requests, proxy bypass and upstream/gateway failure cannot restore host networking', async () => {
  const bed = await fixture();
  const sandbox = await browser(bed.socket);
  const page = sandbox.context.pages()[0]!;
  await page.goto('http://fixture.invalid/');

  for (const url of [
    bed.hostUrl,
    `http://[::1]:${bed.hostPort}`,
    'http://fixture.invalid/redirect',
  ]) {
    await page.goto(url).catch(() => {});
    expect(await page.locator('body').innerText()).not.toContain('HOST_ONLY');
  }
  await page.goto('http://fixture.invalid/');
  const results = await page.evaluate(async (hostUrl) => {
    const fetchResponse = await fetch(`${hostUrl}/fetch`, {
      mode: 'no-cors',
      signal: AbortSignal.timeout(2000),
    }).then((response) => response.type);
    const imageBlocked = await new Promise<boolean>((resolve) => {
      const image = new Image();
      image.onload = () => resolve(false);
      image.onerror = () => resolve(true);
      image.src = `${hostUrl}/image`;
    });
    const websocketBlocked = await new Promise<boolean>((resolve) => {
      const socket = new WebSocket(`${hostUrl.replace('http:', 'ws:')}/socket`);
      const timer = setTimeout(() => {
        socket.close();
        resolve(true);
      }, 2000);
      socket.onopen = () => {
        clearTimeout(timer);
        socket.close();
        resolve(false);
      };
      socket.onerror = () => {
        clearTimeout(timer);
        resolve(true);
      };
    });
    return { fetchResponse, imageBlocked, websocketBlocked };
  }, bed.hostUrl);
  expect(results).toEqual({ fetchResponse: 'opaque', imageBlocked: true, websocketBlocked: true });
  expect(bed.decisions).toContain(`GET ${bed.hostUrl}/fetch`);
  expect(bed.decisions).toContain(`CONNECT 127.0.0.1:${bed.hostPort}`);

  // A separate public Playwright context deliberately bypasses the forced gateway proxy.
  const direct = await sandbox.context
    .browser()!
    .newContext({ proxy: { server: 'http://127.0.0.1:' + bed.hostPort } });
  const directPage = await direct.newPage();
  await expect(directPage.goto(bed.hostUrl, { timeout: 5000 })).rejects.toThrow(
    /ERR_PROXY_CONNECTION_FAILED/,
  );
  await direct.close();
  await expect(
    page.goto('http://fixture.invalid/upstream-failure', { timeout: 5000 }),
  ).rejects.toThrow();
  await expect(page.goto('https://fixture.invalid/', { timeout: 5000 })).rejects.toThrow();
  expect(bed.hostRequests()).toBe(0);

  await closeServer(bed.gateway);
  await expect(page.goto('http://fixture.invalid/offline', { timeout: 5000 })).rejects.toThrow();
  await expect(page.goto(bed.hostUrl, { timeout: 5000 })).rejects.toThrow();
  expect(bed.hostRequests()).toBe(0);
}, 60_000);

test('TLS certificate verification survives the namespace relay and CONNECT tunnel', async () => {
  const bed = await fixture();
  const key = join(bed.directory, 'key.pem');
  const cert = join(bed.directory, 'cert.pem');
  await execute('/usr/bin/openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=fixture.invalid',
    '-addext',
    'subjectAltName=DNS:fixture.invalid',
    '-keyout',
    key,
    '-out',
    cert,
  ]);
  const tls = createHttpsServer(
    { key: await fs.readFile(key), cert: await fs.readFile(cert) },
    (_request, response) => {
      response.end('SHOULD_NOT_ACCEPT_SELF_SIGNED_CERTIFICATE');
    },
  );
  tls.listen(0, '127.0.0.1');
  await once(tls, 'listening');
  const address = tls.address();
  if (!address || typeof address === 'string') throw new Error('No TLS fixture address');
  const tunnels = new Set<Duplex>();
  cleanups.push(async () => {
    for (const tunnel of tunnels) tunnel.destroy();
    await closeServer(tls);
  });
  bed.gateway.removeAllListeners('connect');
  bed.gateway.on('connect', (request, socket, head) => {
    if (request.url !== 'fixture.invalid:443') {
      socket.destroy();
      return;
    }
    const upstream = connect(address.port, '127.0.0.1');
    tunnels.add(socket);
    tunnels.add(upstream);
    upstream.once('connect', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    socket.on('error', () => upstream.destroy());
    upstream.on('error', () => socket.destroy());
    socket.on('close', () => upstream.destroy());
  });
  const sandbox = await browser(bed.socket);

  await expect(sandbox.context.pages()[0]!.goto('https://fixture.invalid/')).rejects.toThrow(
    /ERR_CERT_AUTHORITY_INVALID/,
  );
  expect(tunnels.size).toBeGreaterThan(0);
  expect(bed.hostRequests()).toBe(0);
}, 30_000);

test('context close also removes its wrapper and bounds popup tabs', async () => {
  const bed = await fixture();
  const launch = vi.spyOn(chromium, 'launchPersistentContext');
  const sandbox = await browser(bed.socket);
  const directory = dirname(launch.mock.calls[0]![1]!.executablePath!);
  for (let index = 1; index < 8; index++) await sandbox.context.newPage();
  const overflow = await sandbox.context.newPage().catch(() => null);
  await expect.poll(() => overflow === null || overflow.isClosed()).toBe(true);
  expect(sandbox.context.pages()).toHaveLength(8);
  const pids = await ownedPids(directory);

  await sandbox.context.close();
  await sandbox.close();
  await assertReaped(pids);
  await expect(fs.stat(directory)).rejects.toMatchObject({ code: 'ENOENT' });
}, 60_000);

test('rejects a non-Linux platform before creating artifacts or launching', async () => {
  vi.spyOn(os, 'platform').mockReturnValue('darwin');
  const launch = vi.spyOn(chromium, 'launchPersistentContext');
  await expect(createSandboxBrowser({ gatewaySocket: '/unused' })).rejects.toBeInstanceOf(
    SandboxUnsupportedError,
  );
  expect(launch).not.toHaveBeenCalled();
});

test.each(['/usr/bin/bwrap', '/usr/bin/socat', '/usr/bin/chromium'])(
  'missing prerequisite %s fails closed',
  async (missing) => {
    const nativeFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.spyOn(fs, 'access').mockImplementation(async (path, mode) => {
      if (path === missing) throw new Error('Fixture missing executable');
      await nativeFs.access(path, mode);
    });
    const launch = vi.spyOn(chromium, 'launchPersistentContext');
    await expect(createSandboxBrowser({ gatewaySocket: '/unused' })).rejects.toMatchObject({
      code: 'BROWSER_SANDBOX_UNSUPPORTED',
      message: expect.stringContaining('requires bwrap'),
    });
    expect(launch).not.toHaveBeenCalled();
  },
);

test('rejects missing, public, symlink and regular-file gateway paths without launch', async () => {
  const bed = await fixture();
  const launch = vi.spyOn(chromium, 'launchPersistentContext');
  const alias = join(bed.directory, 'alias.sock');
  const regular = join(bed.directory, 'regular');
  await fs.symlink(bed.socket, alias);
  await fs.writeFile(regular, '', { mode: 0o600 });
  for (const gatewaySocket of [join(bed.directory, 'absent'), alias, regular]) {
    await expect(createSandboxBrowser({ gatewaySocket })).rejects.toMatchObject({
      code: 'BROWSER_SANDBOX_UNSUPPORTED',
    });
  }
  await fs.chmod(bed.socket, 0o666);
  await expect(createSandboxBrowser({ gatewaySocket: bed.socket })).rejects.toMatchObject({
    code: 'BROWSER_SANDBOX_UNSUPPORTED',
  });
  await fs.chmod(bed.socket, 0o600);
  await fs.chmod(bed.directory, 0o755);
  await expect(createSandboxBrowser({ gatewaySocket: bed.socket })).rejects.toMatchObject({
    code: 'BROWSER_SANDBOX_UNSUPPORTED',
  });
  expect(launch).not.toHaveBeenCalled();
});

test('denied namespace launch removes its owned wrapper and never retries unrestricted', async () => {
  const bed = await fixture();
  const launch = vi
    .spyOn(chromium, 'launchPersistentContext')
    .mockRejectedValue(new Error('fixture: kernel denied user namespace'));
  await expect(createSandboxBrowser({ gatewaySocket: bed.socket })).rejects.toMatchObject({
    code: 'BROWSER_SANDBOX_UNSUPPORTED',
  });
  expect(launch).toHaveBeenCalledTimes(1);
  const options = launch.mock.calls[0]![1]!;
  expect(options.chromiumSandbox).toBe(true);
  expect(options.ignoreHTTPSErrors).toBe(false);
  expect(options.args).toContain('--proxy-bypass-list=<-loopback>');
  await expect(fs.stat(dirname(options.executablePath!))).rejects.toMatchObject({ code: 'ENOENT' });
});

test('failed process ownership fencing retains artifacts instead of claiming cleanup', async () => {
  const bed = await fixture();
  const launch = vi
    .spyOn(chromium, 'launchPersistentContext')
    .mockRejectedValue(new Error('Fixture launch rejection'));
  const fence = vi
    .spyOn(ProcessOwnership.prototype, 'kill')
    .mockRejectedValue(new Error('Fixture fencing failure'));
  const failure = await createSandboxBrowser({ gatewaySocket: bed.socket }).catch(
    (error: Error) => error,
  );
  expect(failure).toBeInstanceOf(BrowserLaunchFailure);
  const directory = dirname(launch.mock.calls[0]![1]!.executablePath!);
  cleanups.push(() => fs.rm(directory, { recursive: true, force: true }));
  expect(await fs.stat(join(directory, 'launch.sh'))).toBeDefined();

  fence.mockRestore();
  if (!(failure instanceof BrowserLaunchFailure)) throw new Error('Missing cleanup ownership');
  await failure.close();
  await expect(fs.stat(directory)).rejects.toMatchObject({ code: 'ENOENT' });
});
