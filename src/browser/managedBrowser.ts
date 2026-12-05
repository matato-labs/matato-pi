import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  BrowserLaunchFailure,
  BrowserStartupError,
  type BrowserDriver,
} from '../domain/browser/index.ts';
import { ManagedBrowserDriver } from './driver.ts';
import { createSandboxBrowser, type SandboxBrowser } from './sandboxBrowser.ts';

export async function createManagedBrowser(
  changed: () => void,
  launch: () => Promise<SandboxBrowser> = createSandboxBrowser,
): Promise<BrowserDriver> {
  const directory = await mkdtemp(join(tmpdir(), 'matato-browser-runtime-'));
  let browser: SandboxBrowser | undefined;
  let failedSandboxClose: (() => Promise<void>) | undefined;
  let closed = false;
  const dispose = async (): Promise<void> => {
    if (closed) return;
    await (browser?.close() ?? failedSandboxClose?.());
    await rm(directory, { recursive: true, force: true });
    closed = true;
  };
  try {
    browser = await launch();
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
    if (error instanceof BrowserStartupError && !(error instanceof BrowserLaunchFailure))
      throw error;
    throw new BrowserStartupError(browser ? 'connection' : 'launch');
  }
}
