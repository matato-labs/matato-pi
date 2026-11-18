import { randomBytes } from 'node:crypto';

import { createManagedBrowser } from '../browser/managedBrowser.ts';
import { BrowserService } from '../domain/browser/index.ts';
import type { PiPort, PiRuntime, RuntimeStart, Session } from '../domain/sessions/index.ts';

export type BrowserRuntimeOptions = {
  workspaceId: string;
  baseUrl(): string;
  externalOrigin?: string;
  deniedHosts?: string;
  available?(session: Session): boolean;
};

type IngressHeaders = {
  forwarded?: string;
  'x-forwarded-host'?: string | Array<string>;
  'x-forwarded-proto'?: string | Array<string>;
  'x-forwarded-for'?: string | Array<string>;
  'x-real-ip'?: string | Array<string>;
};

function unsupportedIngress(headers: IngressHeaders, externalOrigin?: string): boolean {
  const host = headers['x-forwarded-host'];
  const configured = externalOrigin ? new URL(externalOrigin).host : undefined;
  // Reject unclassified proxies instead of assuming their public names are denied.
  return (
    headers.forwarded !== undefined ||
    (host !== undefined && (typeof host !== 'string' || host !== configured)) ||
    ([headers['x-forwarded-proto'], headers['x-forwarded-for'], headers['x-real-ip']].some(
      (value) => value !== undefined,
    ) &&
      !configured)
  );
}

export function createBrowserRuntime(options: BrowserRuntimeOptions) {
  let blocked = false;
  const extraHosts =
    options.deniedHosts
      ?.split(',')
      .map((host) => host.trim())
      .filter(Boolean) ?? [];
  const browser = new BrowserService({
    workspaceId: options.workspaceId,
    available: options.available,
    now: Date.now,
    secret: () => randomBytes(32).toString('base64url'),
    launch: async (_scope, changed) => {
      if (blocked) throw new Error('Browser ingress is unsupported');
      const base = new URL(options.baseUrl());
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname))
        throw new Error('Browser ingress is unsupported');
      return createManagedBrowser(
        [
          ...new Set([
            base.hostname,
            ...(options.externalOrigin ? [new URL(options.externalOrigin).hostname] : []),
            ...extraHosts,
          ]),
        ],
        changed,
      );
    },
  });

  function inspectIngress(headers: IngressHeaders): void {
    if (!unsupportedIngress(headers, options.externalOrigin) || blocked) return;
    blocked = true;
    void browser.revokeAll().catch(() => {});
  }

  return { browser, inspectIngress };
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
    },
  };
}
