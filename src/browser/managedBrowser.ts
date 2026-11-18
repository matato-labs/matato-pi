import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { BrowserLaunchFailure, type BrowserDriver } from '../domain/browser/index.ts';
import { ManagedBrowserDriver } from './driver.ts';
import { startEgressGateway, type EgressGateway } from './egress.ts';
import { createSandboxBrowser, type SandboxBrowser } from './sandboxBrowser.ts';

export async function createManagedBrowser(
  deniedHosts: Array<string>,
  changed: () => void,
): Promise<BrowserDriver> {
  const directory = await mkdtemp(join(tmpdir(), 'matato-browser-runtime-'));
  let gateway: EgressGateway | undefined;
  let browser: SandboxBrowser | undefined;
  let failedSandboxClose: (() => Promise<void>) | undefined;
  let closed = false;
  const dispose = async (): Promise<void> => {
    if (closed) return;
    const stopped = await Promise.allSettled([
      gateway?.close(),
      browser?.close() ?? failedSandboxClose?.(),
    ]);
    if (stopped.some((result) => result.status === 'rejected'))
      throw new Error('Browser cleanup unconfirmed');
    await rm(directory, { recursive: true, force: true });
    closed = true;
  };
  try {
    gateway = await startEgressGateway({ socketPath: join(directory, 'egress.sock'), deniedHosts });
    browser = await createSandboxBrowser({ gatewaySocket: join(directory, 'egress.sock') });
    const driver = new ManagedBrowserDriver(
      browser.context,
      join(directory, 'output'),
      dispose,
      changed,
    );
    await driver.initialize();
    return driver;
  } catch (error) {
    if (error instanceof BrowserLaunchFailure) failedSandboxClose = error.close;
    try {
      await dispose();
    } catch {
      throw new BrowserLaunchFailure(dispose);
    }
    throw new Error('Browser unavailable on this host');
  }
}
