import { randomBytes } from 'node:crypto';

import { CompanionPool } from '../browser/companionPool.ts';
import { createManagedBrowser } from '../browser/managedBrowser.ts';
import { BrowserService } from '../domain/browser/index.ts';
import type { PiPort, PiRuntime, RuntimeStart, Session } from '../domain/sessions/index.ts';

export type BrowserRuntimeOptions = {
  workspaceId: string;
  available?(session: Session): boolean;
};

class RuntimeBrowserService extends BrowserService {
  constructor(
    options: BrowserRuntimeOptions,
    readonly pool?: CompanionPool,
  ) {
    super({
      workspaceId: options.workspaceId,
      available: options.available,
      now: Date.now,
      secret: () => randomBytes(32).toString('base64url'),
      launch: (_scope, changed) => createManagedBrowser(changed, pool && (() => pool.launch())),
    });
  }
}

export function createBrowserRuntime(options: BrowserRuntimeOptions): BrowserService {
  const pool = process.env.MATATO_PI_BROWSER_COMPANION === '1' ? new CompanionPool() : undefined;
  return new RuntimeBrowserService(options, pool);
}

/** Revoke synchronously, then reap the browser before the existing Pi stop handle. */
export function withBrowserRuntime(
  pi: PiPort,
  browser: BrowserService,
  onError: (error: Error) => void,
): PiPort {
  const reportCleanupFailure = () => onError(new Error('Browser cleanup unconfirmed'));

  function start(options: RuntimeStart): PiRuntime {
    const runtimeGeneration = options.generation;
    browser.track(options.session, runtimeGeneration);
    const revoke = () => browser.revoke(options.session.id, runtimeGeneration);
    let runtime: PiRuntime;
    try {
      runtime = pi.start({
        ...options,
        onExit: (message) => {
          void revoke().catch(reportCleanupFailure);
          options.onExit(message);
        },
        onFailure: (message) => {
          void revoke().catch(reportCleanupFailure);
          options.onFailure?.(message);
        },
      });
    } catch (error) {
      void revoke().catch(reportCleanupFailure);
      throw error;
    }
    return {
      request: (command) => runtime.request(command),
      respond: (response) => runtime.respond(response),
      setGeneration: (next) => {
        // Pi rotates this credential generation on every agent_start, not every process start.
        runtime.setGeneration(next);
        browser.authorizeBotGeneration(options.session.id, runtimeGeneration, next);
      },
      stop: async () => {
        try {
          await revoke();
        } finally {
          await runtime.stop();
        }
      },
    };
  }

  return {
    start,
    discoverModels: () => pi.discoverModels(),
    close: async () => {
      try {
        await browser.close();
      } finally {
        await pi.close();
      }
      // Never release the reverse listener while Pi processes can still claim its port,
      // or while a failed browser cleanup needs a worker acknowledgement on retry.
      if (browser instanceof RuntimeBrowserService) browser.pool?.close();
    },
  };
}
