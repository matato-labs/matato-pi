import { constants } from 'node:fs';
import { access, lstat, mkdtemp, readlink, realpath, writeFile } from 'node:fs/promises';
import { platform, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { chromium, type BrowserContext } from 'playwright';

import { BrowserLaunchFailure } from '../domain/browser/index.ts';
import { ProcessOwnership } from '../pi/processOwnership.ts';

export class SandboxUnsupportedError extends Error {
  readonly code = 'BROWSER_SANDBOX_UNSUPPORTED';

  constructor(reason: string) {
    super(`Sandboxed browser unavailable: ${reason}`);
    this.name = 'SandboxUnsupportedError';
  }
}

export interface SandboxBrowser {
  context: BrowserContext;
  close(): Promise<void>;
}

export interface SandboxBrowserOptions {
  gatewaySocket: string;
}

async function checkHostLayout(): Promise<void> {
  try {
    for (const executable of ['/usr/bin/bwrap', '/usr/bin/socat', '/usr/bin/chromium']) {
      await access(executable, constants.X_OK);
    }
    for (const directory of ['/etc/fonts', '/etc/ssl/certs', '/etc/ca-certificates/extracted']) {
      await access(directory, constants.R_OK);
    }
    // This adapter supports the demonstrated merged-/usr layout, not distro launchers in general.
    for (const [path, target] of [
      ['/lib', 'usr/lib'],
      ['/lib64', 'usr/lib'],
      ['/bin', 'usr/bin'],
    ]) {
      if ((await readlink(path)) !== target) throw new Error('Unsupported filesystem layout');
    }
  } catch {
    throw new SandboxUnsupportedError(
      'requires bwrap, socat, Chromium, fonts, CA roots and the reference merged-/usr layout',
    );
  }
}

async function checkGatewaySocket(gatewaySocket: string): Promise<string> {
  try {
    const socket = await lstat(gatewaySocket);
    const canonical = await realpath(gatewaySocket);
    const parent = await lstat(dirname(canonical));
    if (
      !socket.isSocket() ||
      socket.uid !== process.getuid?.() ||
      (socket.mode & 0o777) !== 0o600
    ) {
      throw new Error('Invalid socket');
    }
    if (!parent.isDirectory() || parent.uid !== process.getuid?.() || (parent.mode & 0o077) !== 0) {
      throw new Error('Gateway directory must be private');
    }
    return canonical;
  } catch {
    throw new SandboxUnsupportedError(
      'requires an owned mode-600 gateway socket in a private directory',
    );
  }
}

async function prerequisites(gatewaySocket: string): Promise<string> {
  if (platform() !== 'linux' || !process.getuid || process.getuid() === 0) {
    throw new SandboxUnsupportedError('requires non-root Linux with user namespaces');
  }
  await checkHostLayout();
  return checkGatewaySocket(gatewaySocket);
}

function quote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function launcher(directory: string, socket: string, ownership: ProcessOwnership): string {
  const profile = join(directory, 'profile');
  const args = [
    '--unshare-user',
    '--unshare-net',
    '--unshare-pid',
    '--unshare-ipc',
    '--unshare-uts',
    '--die-with-parent',
    '--new-session',
    '--clearenv',
    '--setenv',
    'PATH',
    '/usr/bin',
    '--setenv',
    'HOME',
    '/home/browser',
    '--setenv',
    'LANG',
    'C.UTF-8',
    '--setenv',
    'MATATO_PI_PROCESS_OWNER_ID',
    ownership.environment.MATATO_PI_PROCESS_OWNER_ID,
    '--ro-bind',
    '/usr',
    '/usr',
    '--symlink',
    'usr/lib',
    '/lib',
    '--symlink',
    'usr/lib',
    '/lib64',
    '--symlink',
    'usr/bin',
    '/bin',
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    '--size',
    '268435456',
    '--tmpfs',
    '/tmp',
    '--dir',
    profile,
    '--chmod',
    '0700',
    directory,
    '--chmod',
    '0700',
    profile,
    '--dir',
    '/home/browser',
    '--chmod',
    '0700',
    '/home/browser',
    '--ro-bind',
    '/etc/fonts',
    '/etc/fonts',
    '--ro-bind',
    '/etc/ssl/certs',
    '/etc/ssl/certs',
    '--ro-bind',
    '/etc/ca-certificates/extracted',
    '/etc/ca-certificates/extracted',
    '--ro-bind',
    join(directory, 'hosts'),
    '/etc/hosts',
    '--ro-bind',
    socket,
    '/run/gateway.sock',
    '--chdir',
    '/home/browser',
    '/bin/sh',
    '-c',
    // The relay must not retain Playwright's CDP descriptors. Bubblewrap inherits them for Chromium.
    '/usr/bin/socat TCP4-LISTEN:18081,bind=127.0.0.1,reuseaddr,fork,max-children=64 UNIX-CONNECT:/run/gateway.sock 3>&- 4>&- & exec /usr/bin/chromium "$@"',
    'matato-sandbox',
  ];
  return `#!/bin/sh\nset -eu\numask 077\nulimit -c 0\nexec /usr/bin/bwrap ${args.map(quote).join(' ')} "$@"\n`;
}

async function verifySandbox(context: BrowserContext): Promise<void> {
  const page = context.pages()[0];
  if (!page) throw new Error('No browser page');
  const cdp = await context.newCDPSession(page);
  try {
    const { product } = await cdp.send('Browser.getVersion');
    if (!product.startsWith('Chrome/155.')) throw new Error('Unsupported Chromium version');
  } finally {
    await cdp.detach();
  }
  await page.goto('chrome://sandbox');
  await page.getByText('You are adequately sandboxed.').waitFor();
  const status = await page.locator('body').innerText();
  for (const requirement of [
    /Layer 1 Sandbox\s+Namespace/,
    /PID namespaces\s+Yes/,
    /Network namespaces\s+Yes/,
    /Seccomp-BPF sandbox\s+Yes/,
  ]) {
    if (!requirement.test(status)) throw new Error('Chromium sandbox verification failed');
  }
  await page.goto('about:blank');
}

/** Reference Linux launcher only. Never retries outside the private network namespace. */
export async function createSandboxBrowser(
  options: SandboxBrowserOptions,
): Promise<SandboxBrowser> {
  const socket = await prerequisites(options.gatewaySocket);
  const ownership = new ProcessOwnership();
  const prefix = `matato-pi-browser-${ownership.environment.MATATO_PI_PROCESS_OWNER_ID}-`;
  // shortcut: SIGKILL can leave wrapper files, add ownership-fenced scavenging with runtime recovery.
  const directory = await mkdtemp(join(tmpdir(), prefix));
  let context: BrowserContext | undefined;
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closing ??= (async () => {
      // Confirm termination before deleting artifacts; failed ownership fencing retains them.
      await ownership.kill();
      await context?.close().catch((error) => {
        // The kill can close Playwright's target before the close request reaches it.
        if (
          !(error instanceof Error) ||
          error.message !== 'browserContext.close: Target page, context or browser has been closed'
        ) {
          throw error;
        }
      });
      await ownership.cleanArtifacts();
    })().catch((error: Error) => {
      closing = undefined;
      throw error;
    });
    return closing;
  };

  try {
    const executablePath = join(directory, 'launch.sh');
    await writeFile(join(directory, 'hosts'), '127.0.0.1 localhost\n::1 localhost\n', {
      mode: 0o600,
    });
    await writeFile(executablePath, launcher(directory, socket, ownership), { mode: 0o700 });
    context = await chromium.launchPersistentContext(resolve(directory, 'profile'), {
      executablePath,
      chromiumSandbox: true,
      headless: true,
      viewport: { width: 720, height: 1280 },
      deviceScaleFactor: 1,
      acceptDownloads: false,
      ignoreHTTPSErrors: false,
      env: { PATH: '/usr/bin', ...ownership.environment },
      timeout: 15_000,
      args: [
        '--disable-gpu',
        '--proxy-server=http://127.0.0.1:18081',
        '--proxy-bypass-list=<-loopback>',
        '--renderer-process-limit=8',
      ],
    });
    context.setDefaultTimeout(5_000);
    context.setDefaultNavigationTimeout(15_000);
    // Retain cleanup failure for the owner's explicit close(), without logging browser data.
    context.on('close', () => {
      void close().catch(() => {});
    });
    context.on('page', (page) => {
      if (page.context().pages().length > 8) void page.close().catch(() => close().catch(() => {}));
    });
    await verifySandbox(context);
    return { context, close };
  } catch {
    try {
      await close();
    } catch {
      throw new BrowserLaunchFailure(close);
    }
    throw new SandboxUnsupportedError(
      'namespace or nested Chromium sandbox launch failed; no fallback was attempted',
    );
  }
}
