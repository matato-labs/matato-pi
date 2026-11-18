import { expect, test } from 'vitest';

import { BrowserService, type BrowserDriver } from '../../src/domain/browser/index.ts';
import type { PiPort, PiRuntime, RuntimeStart, Session } from '../../src/domain/sessions/types.ts';
import { createBrowserRuntime, withBrowserRuntime } from '../../src/server/browserRuntime.ts';

const session: Session = {
  id: 'fixture',
  name: 'Fixture',
  agent_id: 1,
  source: 'web',
  status: 'stopped',
  session_file: null,
  pi_session_id: null,
  pinned_at: null,
  archived_at: null,
  last_activity_at: null,
  created_at: '',
  updated_at: '',
};

function fixture(launchReady: Promise<void> = Promise.resolve()) {
  const events: Array<string> = [];
  const callbacks: Array<RuntimeStart> = [];
  let finishClose = () => {};
  const closing = new Promise<void>((resolve) => {
    finishClose = resolve;
  });
  const driver: BrowserDriver = {
    list: async () => ({ tools: [] }),
    call: async (name) => {
      events.push(name);
      return {};
    },
    tabs: async () => [{ targetId: 'target', title: 'Fixture', url: 'about:blank' }],
    capture: async () => {},
    input: async () => {},
    releaseInputs: async () => {},
    detachBot: async () => {},
    refreshBot: async () => {},
    close: async () => {
      events.push('browser.close');
      await closing;
    },
  };
  const browser = new BrowserService({
    workspaceId: 'fixture',
    now: Date.now,
    secret: () => crypto.randomUUID(),
    launch: async () => {
      await launchReady;
      return driver;
    },
  });
  const runtime: PiRuntime = {
    request: async () => ({ type: 'response', success: true }),
    respond: async () => {},
    stop: async () => {
      events.push('pi.stop');
    },
    setGeneration: () => {
      events.push('pi.generation');
    },
  };
  const pi: PiPort = {
    start: (options) => {
      callbacks.push(options);
      return runtime;
    },
    discoverModels: async () => [],
    close: async () => {
      events.push('pi.close');
    },
  };
  const options = (generation: string): RuntimeStart => ({
    session,
    generation,
    profile: null,
    model: null,
    thinkingLevel: 'off',
    onEvent: () => {},
    onExit: () => {
      events.push('exit');
    },
    onFailure: () => {
      events.push('failure');
    },
  });
  return { browser, pi: withBrowserRuntime(pi, browser), options, callbacks, events, finishClose };
}

test('stop revokes viewer admission synchronously and waits for owned browser cleanup before Pi stop', async () => {
  const { browser, pi, options, events, finishClose } = fixture();
  const runtime = pi.start(options('g1'));
  await browser.bot('fixture', 'g1', { type: 'list' });
  const token = browser.admission('fixture');

  const stopped = runtime.stop();
  expect(browser.metadata('fixture').status).toBe('ended');
  expect(() =>
    browser.connect(
      'fixture',
      token.token,
      () => true,
      () => {},
    ),
  ).toThrow();
  await expect.poll(() => events).toEqual(['browser.close']);
  finishClose();
  await stopped;
  expect(events).toEqual(['browser.close', 'pi.stop']);
  await pi.close();
  expect(events.at(-1)).toBe('pi.close');
});

test('turn credential changes retain the same browser, while failure/exit cannot revoke a newer runtime', async () => {
  const { browser, pi, options, callbacks, events, finishClose } = fixture();
  const first = pi.start(options('g1'));
  await browser.bot('fixture', 'g1', { type: 'list' });
  const token = browser.admission('fixture');
  const before = browser.metadata('fixture');
  first.setGeneration('g2');
  expect(browser.metadata('fixture')).toEqual(before);
  await expect(browser.bot('fixture', 'g1', { type: 'list' })).rejects.toThrow(/generation/);
  await browser.bot('fixture', 'g2', { type: 'list' });
  expect(browser.metadata('fixture').generation).toBe('g1');
  expect(() =>
    browser.connect(
      'fixture',
      token.token,
      () => true,
      () => {},
    ),
  ).not.toThrow();
  callbacks[0]!.onFailure?.('fixture failure');
  expect(browser.metadata('fixture').status).toBe('ended');
  expect(events).toContain('failure');

  pi.start(options('g3'));
  callbacks[0]!.onExit('old worker exited');
  expect(browser.metadata('fixture')).toMatchObject({ generation: 'g3', status: 'not-started' });
  callbacks[1]!.onExit('current worker exited');
  expect(browser.metadata('fixture').status).toBe('ended');
  finishClose();
  await pi.close();
});

test('a revoked turn waiting for startup cannot mutate the browser retained by the new turn', async () => {
  let finishLaunch = () => {};
  const ready = new Promise<void>((resolve) => {
    finishLaunch = resolve;
  });
  const { browser, pi, options, events, finishClose } = fixture(ready);
  const runtime = pi.start(options('g1'));
  const stale = browser.bot('fixture', 'g1', {
    type: 'call',
    name: 'browser_click',
    arguments: { ref: 'e1' },
  });
  const rejected = expect(stale).rejects.toThrow(/generation/);
  const before = browser.metadata('fixture');
  expect(before.status).toBe('starting');
  runtime.setGeneration('g2');
  finishLaunch();
  await rejected;
  expect(events).not.toContain('browser_click');
  await browser.bot('fixture', 'g2', { type: 'call', name: 'browser_snapshot', arguments: {} });
  expect(events).toContain('browser_snapshot');
  expect(browser.metadata('fixture')).toMatchObject({
    generation: before.generation,
    browserId: before.browserId,
    status: 'watching',
  });
  finishClose();
  await pi.close();
});

test('browser-only revocation does not prevent Pi turn credentials or ordinary commands from advancing', async () => {
  const { browser, pi, options, events, finishClose } = fixture();
  const runtime = pi.start(options('runtime'));
  await browser.bot('fixture', 'runtime', { type: 'list' });
  finishClose();
  await browser.revoke('fixture', 'runtime');

  runtime.setGeneration('next-turn');
  expect(events.at(-1)).toBe('pi.generation');
  expect(await runtime.request({ type: 'get_state' })).toMatchObject({ success: true });
  expect(browser.metadata('fixture').status).toBe('ended');
  await expect(browser.bot('fixture', 'next-turn', { type: 'list' })).rejects.toThrow(
    /unavailable/,
  );
  await pi.close();
});

test('an unclassified proxy disables browser launch but leaves ordinary Pi sessions available', async () => {
  const runtime = createBrowserRuntime({
    workspaceId: 'fixture',
    baseUrl: () => 'http://127.0.0.1:4444',
  });
  runtime.inspectIngress({ 'x-forwarded-for': '198.51.100.10' });
  runtime.browser.track(session, 'g1');
  await expect(runtime.browser.bot('fixture', 'g1', { type: 'list' })).rejects.toThrow(
    /unavailable/,
  );
  expect(runtime.browser.metadata('fixture').status).toBe('unsupported');
  runtime.browser.track(session, 'g2');
  expect(runtime.browser.metadata('fixture').status).toBe('not-started');
  await runtime.browser.close();
});
