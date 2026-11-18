import { expect, test } from 'vitest';

import {
  BrowserService,
  BrowserLaunchFailure,
  type BrowserDriver,
  type BrowserScope,
} from '../../../src/domain/browser/index.ts';
import type { JsonValue, Session } from '../../../src/domain/sessions/index.ts';
import type {
  BrowserFrame,
  BrowserInput,
  BrowserServerMessage,
} from '../../../src/shared/browser.ts';

function session(id = 'one'): Session {
  return {
    id,
    name: id,
    agent_id: 1,
    source: 'web',
    status: 'idle',
    session_file: null,
    pi_session_id: null,
    pinned_at: null,
    archived_at: null,
    last_activity_at: null,
    created_at: '',
    updated_at: '',
  };
}

function held<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

class Driver implements BrowserDriver {
  events: Array<string> = [];
  operation?: Promise<JsonValue>;
  sink?: Parameters<BrowserDriver['capture']>[1];
  targets: Array<string> = [];
  now = 1000;

  async list() {
    this.events.push('list');
    return { tools: [] };
  }
  async call() {
    this.events.push('call');
    return this.operation ?? {};
  }
  pages = [
    { targetId: 'target', title: 'Fixture', url: 'https://example.com/', botSelected: true },
    { targetId: 'popup', title: 'Popup', url: 'https://example.com/popup' },
  ];

  async tabs() {
    return this.pages;
  }
  async detachBot() {
    this.events.push('detach');
  }
  async refreshBot() {
    this.events.push('refresh');
  }
  async releaseInputs() {
    this.events.push('release');
  }
  async input(_targetId: string, input: BrowserInput) {
    this.events.push(input.kind);
  }
  async close() {
    this.events.push('close');
  }
  async capture(targets: Array<string>, sink: Parameters<BrowserDriver['capture']>[1]) {
    this.targets = targets;
    this.sink = sink;
  }
  frame(targetId = 'target') {
    this.sink?.({ targetId, capturedAt: this.now, width: 1280, height: 720, jpeg: 'AA==' });
  }
}

function fixture() {
  const drivers: Array<Driver> = [];
  let sequence = 0;
  let now = 1000;
  let notify = () => {};
  const service = new BrowserService({
    workspaceId: 'fixture',
    now: () => now,
    secret: () => `secret-${++sequence}`,
    launch: async (_scope, changed) => {
      notify = changed;
      const driver = new Driver();
      drivers.push(driver);
      return driver;
    },
  });
  service.track(session(), 'g1');
  return {
    service,
    drivers,
    notify: () => notify(),
    advance: (ms: number) => {
      now += ms;
    },
  };
}

function connect(service: BrowserService, id = 'one') {
  const messages: Array<BrowserServerMessage> = [];
  let accepts = true;
  let ended = false;
  const { token } = service.admission(id);
  const viewer = service.connect(
    id,
    token,
    (message) => {
      messages.push(message);
      return accepts;
    },
    () => {
      ended = true;
    },
  );
  return {
    viewer,
    messages,
    ended: () => ended,
    slow: () => {
      accepts = false;
    },
  };
}

function frame(messages: Array<BrowserServerMessage>): BrowserFrame {
  const message = messages.findLast((message) => message.type === 'frame');
  if (!message || message.type !== 'frame') throw new Error('Missing frame');
  const { type: _type, ...result } = message;
  return result;
}

function lease(messages: Array<BrowserServerMessage>): string {
  const message = messages.findLast((message) => message.type === 'lease');
  if (!message || message.type !== 'lease') throw new Error('Missing lease');
  return message.lease;
}

function input(frame: BrowserFrame, lease: string) {
  return {
    type: 'input' as const,
    generation: frame.generation,
    browserId: frame.browserId,
    targetId: frame.targetId,
    sequence: frame.sequence,
    lease,
    scale: 0.5,
    offsetX: 12,
    offsetY: 8,
    input: { kind: 'text' as const, text: 'disposable fixture' },
  };
}

test('dialog metadata and decisions work without fresh pixels, but ordinary input and other viewers remain fenced', async () => {
  const { service, drivers, advance, notify } = fixture();
  await service.bot('one', 'g1', { type: 'list' });
  const driver = drivers[0]!;
  const owner = connect(service);
  const observer = connect(service);
  driver.frame();
  const displayed = frame(owner.messages);
  await service.message(owner.viewer, { type: 'displayed', ...displayed });
  await service.message(owner.viewer, { type: 'take' });
  let dialogId = 1;
  const answeringStarted = held<void>();
  const response = held<void>();
  const tabs = driver.tabs.bind(driver);
  driver.tabs = async () =>
    (await tabs()).map((tab) =>
      tab.targetId === 'target' && dialogId
        ? {
            ...tab,
            dialog: {
              id: dialogId,
              type: 'confirm' as const,
              message: 'Fixture confirmation',
              defaultValue: '',
            },
          }
        : tab,
    );
  driver.input = async (_target, operation) => {
    driver.events.push(operation.kind);
    if (operation.kind !== 'dialog' || operation.dialogId !== dialogId)
      throw new Error('No matching fixture dialog');
    if (dialogId === 1) {
      answeringStarted.resolve();
      await response.promise;
    }
    dialogId = dialogId === 1 ? 2 : 0;
  };
  notify();
  await expect
    .poll(() => service.metadata('one').tabs[0]?.dialog?.message)
    .toBe('Fixture confirmation');
  expect(owner.messages.findLast((message) => message.type === 'state')).toMatchObject({
    state: { tabs: [{ dialog: { type: 'confirm' } }, {}] },
  });
  advance(4000);
  const decision = {
    ...input(displayed, lease(owner.messages)),
    offsetY: -100,
    input: { kind: 'dialog' as const, dialogId: 1, accept: true },
  };
  await expect(
    service.message(owner.viewer, input(displayed, lease(owner.messages))),
  ).rejects.toThrow(/Stale/);
  await expect(service.message(observer.viewer, decision)).rejects.toThrow(/controller/);
  await expect(service.message(owner.viewer, { ...decision, browserId: 'forged' })).rejects.toThrow(
    /Stale/,
  );
  const answering = service.message(owner.viewer, decision);
  await answeringStarted.promise;
  await expect(service.message(owner.viewer, decision)).rejects.toThrow(/Stale browser dialog/);
  response.resolve();
  await answering;
  expect(service.metadata('one').tabs[0]?.dialog?.id).toBe(2);
  await expect(service.message(owner.viewer, decision)).rejects.toThrow(/Stale browser dialog/);
  expect(service.metadata('one')).toMatchObject({
    status: 'human-control',
    tabs: [{ dialog: { id: 2 } }, {}],
  });
  await service.message(owner.viewer, { ...decision, input: { ...decision.input, dialogId: 2 } });
  expect(service.metadata('one').tabs[0]?.dialog).toBeUndefined();

  driver.now += 4000;
  driver.frame();
  const latest = frame(owner.messages);
  await service.message(owner.viewer, { type: 'displayed', ...latest });
  await expect(
    service.message(owner.viewer, { ...decision, sequence: latest.sequence }),
  ).rejects.toThrow(/Stale browser dialog/);
  expect(service.metadata('one').status).toBe('human-control');
  await expect(service.bot('one', 'g1', { type: 'list' })).rejects.toThrow(/paused/);
  await service.message(owner.viewer, { type: 'return', lease: decision.lease });
  await service.bot('one', 'g1', { type: 'list' });
  expect(service.metadata('one').status).toBe('watching');
  await service.close();
});

test('takeover drains bot work, detaches MCP, and reconnect can only explicitly return the old lease', async () => {
  const { service, drivers } = fixture();
  expect(service.metadata('one').status).toBe('not-started');
  expect(() => service.admission('one')).toThrow();
  expect(drivers).toHaveLength(0);
  await service.bot('one', 'g1', { type: 'list' });
  const driver = drivers[0]!;
  const owner = connect(service);
  const observer = connect(service);
  driver.frame();
  const displayed = frame(owner.messages);
  await service.message(owner.viewer, { type: 'displayed', ...displayed });
  const active = held<JsonValue>();
  driver.operation = active.promise;
  const operation = service.bot('one', 'g1', {
    type: 'call',
    name: 'browser_click',
    arguments: {},
  });
  await expect.poll(() => driver.events.includes('call')).toBe(true);

  const takeover = service.message(owner.viewer, { type: 'take' });
  expect(service.metadata('one').status).toBe('waiting-for-control');
  await expect(service.bot('one', 'g1', { type: 'list' })).rejects.toThrow();
  expect(driver.events).not.toContain('detach');
  active.resolve({ content: [] });
  await operation;
  await takeover;

  const secret = lease(owner.messages);
  expect(driver.events).toContain('detach');
  expect(observer.messages.some((message) => message.type === 'lease')).toBe(false);
  await expect(service.message(observer.viewer, { type: 'take' })).rejects.toThrow();
  await expect(
    service.message(observer.viewer, input(frame(observer.messages), secret)),
  ).rejects.toThrow();
  await service.message(owner.viewer, input(displayed, secret));
  expect(driver.events).toContain('text');

  await service.disconnect(owner.viewer);
  expect(service.metadata('one').status).toBe('disconnected');
  expect(driver.events.slice(-2)).toEqual(['release', 'detach']);
  await expect(service.bot('one', 'g1', { type: 'list' })).rejects.toThrow();
  const reconnected = connect(service);
  driver.frame();
  await expect(
    service.message(reconnected.viewer, input(frame(reconnected.messages), secret)),
  ).rejects.toThrow();
  await expect(
    service.message(reconnected.viewer, { type: 'return', lease: 'wrong' }),
  ).rejects.toThrow();
  await service.message(reconnected.viewer, { type: 'return', lease: secret });
  expect(driver.events.slice(-3)).toEqual(['release', 'detach', 'refresh']);
  expect(service.metadata('one').status).toBe('watching');
  await service.bot('one', 'g1', { type: 'list' });
  await service.close();
});

test('input needs the latest displayed frame and hiding capture never resumes or closes the browser', async () => {
  const { service, drivers, advance } = fixture();
  await service.bot('one', 'g1', { type: 'list' });
  const driver = drivers[0]!;
  const owner = connect(service);
  driver.frame();
  const first = frame(owner.messages);
  await service.message(owner.viewer, { type: 'take' });
  const secret = lease(owner.messages);
  await expect(service.message(owner.viewer, input(first, secret))).rejects.toThrow();
  await service.message(owner.viewer, { type: 'displayed', ...first });
  driver.frame();
  const latest = frame(owner.messages);
  await service.message(owner.viewer, input(first, secret)); // The newer frame is not displayed yet.
  await service.message(owner.viewer, { type: 'displayed', ...latest });
  await expect(service.message(owner.viewer, input(first, secret))).rejects.toThrow();
  await expect(service.message(owner.viewer, { type: 'displayed', ...first })).rejects.toThrow();
  await expect(
    service.message(owner.viewer, { ...input(latest, secret), targetId: 'popup' }),
  ).rejects.toThrow();
  await expect(
    service.message(owner.viewer, { ...input(latest, secret), scale: NaN }),
  ).rejects.toThrow();
  advance(3001);
  await expect(service.message(owner.viewer, input(latest, secret))).rejects.toThrow();
  expect(driver.events.filter((event) => event === 'text')).toHaveLength(1);

  await service.message(owner.viewer, { type: 'visible', visible: false });
  expect(driver.targets).toEqual([]);
  expect(driver.events).not.toContain('close');
  expect(service.metadata('one').status).toBe('disconnected');
  await service.message(owner.viewer, { type: 'visible', visible: true });
  expect(driver.targets).toEqual(['target']);
  await service.disconnect(owner.viewer);
  expect(driver.targets).toEqual([]);
  expect(service.metadata('one').status).toBe('disconnected');
  await service.close();
});

test('admission is one-use, scoped, expiring, bounded and revoked before generation cleanup', async () => {
  const { service, drivers, advance } = fixture();
  await service.bot('one', 'g1', { type: 'list' });
  const token = service.admission('one');
  expect(() =>
    service.connect(
      'other',
      token.token,
      () => true,
      () => {},
    ),
  ).toThrow();
  expect(() =>
    service.connect(
      'one',
      token.token,
      () => true,
      () => {},
    ),
  ).toThrow();
  const expired = service.admission('one');
  advance(30_000);
  expect(() =>
    service.connect(
      'one',
      expired.token,
      () => true,
      () => {},
    ),
  ).toThrow();
  const first = connect(service);
  connect(service);
  expect(() => connect(service)).toThrow();
  const pending = service.admission('one');

  service.track(session(), 'g2');
  expect(first.ended()).toBe(true);
  expect(() =>
    service.connect(
      'one',
      pending.token,
      () => true,
      () => {},
    ),
  ).toThrow();
  await expect(service.bot('one', 'g1', { type: 'list' })).rejects.toThrow();
  await service.bot('one', 'g2', { type: 'list' });
  expect(drivers[0]!.events).toContain('close');
  expect(service.metadata('one')).toMatchObject({ generation: 'g2', status: 'watching' });
  await service.close();
});

test('view selection cannot change bot target and backpressure cannot authorize an undisplayed frame', async () => {
  const { service, drivers } = fixture();
  await service.bot('one', 'g1', { type: 'list' });
  const driver = drivers[0]!;
  const watcher = connect(service);
  await service.message(watcher.viewer, { type: 'select', targetId: 'popup' });
  expect(driver.events).toEqual(['list']);
  expect(driver.targets).toEqual(['popup']);
  driver.frame('popup');
  const displayed = frame(watcher.messages);
  await service.message(watcher.viewer, { type: 'displayed', ...displayed });
  await service.message(watcher.viewer, { type: 'take' });
  const secret = lease(watcher.messages);
  watcher.slow();
  driver.frame('popup');
  const dropped = frame(watcher.messages);
  expect(dropped.sequence).toBeGreaterThan(displayed.sequence);
  await expect(
    service.message(watcher.viewer, { type: 'displayed', ...dropped }),
  ).rejects.toThrow();
  await expect(service.message(watcher.viewer, input(dropped, secret))).rejects.toThrow();
  await service.close();
});

test('closing a watched popup falls back to the bot tab without ending the browser', async () => {
  const { service, drivers } = fixture();
  await service.bot('one', 'g1', { type: 'list' });
  const driver = drivers[0]!;
  const watcher = connect(service);
  await service.message(watcher.viewer, { type: 'select', targetId: 'popup' });
  driver.frame('popup');
  expect(frame(watcher.messages).targetId).toBe('popup');

  driver.pages = driver.pages.filter((page) => page.targetId !== 'popup');
  expect((await service.inspect('one')).status).toBe('watching');
  expect(watcher.messages.at(-1)).toMatchObject({ type: 'state', targetId: 'target' });
  expect(driver.targets).toEqual(['target']);
  driver.frame('target');
  expect(frame(watcher.messages).targetId).toBe('target');
  expect(watcher.ended()).toBe(false);
  expect(driver.events).toEqual(['list']);
  await service.close();
});

test('closing a controlled popup requires explicit return before the viewer follows the bot tab', async () => {
  const { service, drivers } = fixture();
  await service.bot('one', 'g1', { type: 'list' });
  const driver = drivers[0]!;
  const watcher = connect(service);
  await service.message(watcher.viewer, { type: 'select', targetId: 'popup' });
  driver.frame('popup');
  await service.message(watcher.viewer, { type: 'displayed', ...frame(watcher.messages) });
  await service.message(watcher.viewer, { type: 'take' });

  driver.pages = driver.pages.filter((page) => page.targetId !== 'popup');
  expect((await service.inspect('one')).status).toBe('human-control');
  expect(watcher.messages.at(-1)).toMatchObject({ type: 'state', targetId: 'popup' });
  expect(driver.targets).toEqual([]);

  await service.message(watcher.viewer, { type: 'return', lease: lease(watcher.messages) });
  expect(service.metadata('one').status).toBe('watching');
  expect(watcher.messages.at(-1)).toMatchObject({ type: 'state', targetId: 'target' });
  expect(driver.targets).toEqual(['target']);
  await service.close();
});

test('capacity is two isolated browsers and only one launch runs at a time', async () => {
  const first = held<BrowserDriver>();
  const scopes: Array<BrowserScope> = [];
  const service = new BrowserService({
    workspaceId: 'fixture',
    now: Date.now,
    secret: () => crypto.randomUUID(),
    launch: async (scope) => {
      scopes.push(scope);
      return scopes.length === 1 ? first.promise : new Driver();
    },
  });
  service.track(session(), 'g1');
  service.track(session('two'), 'g2');
  service.track(session('three'), 'g3');
  const one = service.bot('one', 'g1', { type: 'list' });
  const two = service.bot('two', 'g2', { type: 'list' });
  await expect(service.bot('three', 'g3', { type: 'list' })).rejects.toThrow(/capacity/);
  expect(service.metadata('three')).toMatchObject({
    status: 'unsupported',
    unavailableReason: 'capacity',
  });
  expect(scopes).toHaveLength(1);
  first.resolve(new Driver());
  await Promise.all([one, two]);
  expect(scopes.map((scope) => scope.sessionId)).toEqual(['one', 'two']);
  expect(scopes[0]!.browserId).not.toBe(scopes[1]!.browserId);
  await service.revoke('one', 'g1');
  await service.bot('three', 'g3', { type: 'list' });
  expect(service.metadata('three').status).toBe('watching');
  expect(service.metadata('three').unavailableReason).toBeUndefined();
  await service.close();
});

test('capture failure revokes pending admissions and viewers and reaps the browser without exposing page errors', async () => {
  const { service, drivers } = fixture();
  await service.bot('one', 'g1', { type: 'list' });
  const driver = drivers[0]!;
  const watcher = connect(service);
  const pending = service.admission('one');
  driver.capture = async () => {
    throw new Error('fixture page details');
  };
  await service.message(watcher.viewer, { type: 'visible', visible: false });
  await expect.poll(() => service.metadata('one').status).toBe('crashed');
  expect(watcher.ended()).toBe(true);
  expect(() =>
    service.connect(
      'one',
      pending.token,
      () => true,
      () => {},
    ),
  ).toThrow();
  await expect(service.bot('one', 'g1', { type: 'list' })).rejects.toThrow(
    /generation unavailable/,
  );
  expect(JSON.stringify(watcher.messages)).not.toContain('fixture page details');
  await service.close();
  expect(driver.events).toContain('close');
});

test('revocation terminates the browser to unblock active work and removes retained page metadata', async () => {
  const { service, drivers } = fixture();
  await service.bot('one', 'g1', { type: 'list' });
  const driver = drivers[0]!;
  const active = held<JsonValue>();
  driver.operation = active.promise;
  driver.close = async () => {
    driver.events.push('close');
    active.resolve({});
  };
  const operation = service.bot('one', 'g1', {
    type: 'call',
    name: 'browser_click',
    arguments: {},
  });
  await expect.poll(() => driver.events.includes('call')).toBe(true);
  const ended = service.revoke('one', 'g1');
  await expect(operation).rejects.toThrow(/ended/);
  await ended;
  expect(service.metadata('one')).toMatchObject({ status: 'ended', tabs: [] });
  await service.close();
});

test('revoking a queued launch cannot deadlock the earlier launch', async () => {
  const first = held<BrowserDriver>();
  const service = new BrowserService({
    workspaceId: 'fixture',
    now: Date.now,
    secret: () => crypto.randomUUID(),
    launch: () => first.promise,
  });
  service.track(session(), 'g1');
  service.track(session('two'), 'g2');
  const one = service.bot('one', 'g1', { type: 'list' });
  const two = service.bot('two', 'g2', { type: 'list' });
  const ended = service.revoke('two', 'g2');
  first.resolve(new Driver());
  await one;
  await expect(two).rejects.toThrow();
  await ended;
  await service.close();
});

test('an idle human lease expires with input released and bot reads paused until explicit return', async () => {
  const { service, drivers, advance } = fixture();
  await service.bot('one', 'g1', { type: 'list' });
  const driver = drivers[0]!;
  const owner = connect(service);
  driver.frame();
  await service.message(owner.viewer, { type: 'take' });
  const secret = lease(owner.messages);
  advance(120001);
  driver.now += 120001;
  driver.frame();
  const current = frame(owner.messages);
  await service.message(owner.viewer, { type: 'displayed', ...current });

  await expect(service.message(owner.viewer, input(current, secret))).rejects.toThrow();
  await expect.poll(() => driver.events.slice(-2)).toEqual(['release', 'detach']);
  expect(service.metadata('one').status).toBe('disconnected');
  await expect(service.bot('one', 'g1', { type: 'list' })).rejects.toThrow(/paused/);
  await service.message(owner.viewer, { type: 'return', lease: secret });
  expect(service.metadata('one').status).toBe('watching');
  await service.close();
});

test('unconfirmed launch cleanup retains its capacity reservation and can be retried by shutdown', async () => {
  let clean = false;
  const service = new BrowserService({
    workspaceId: 'fixture',
    now: Date.now,
    secret: () => crypto.randomUUID(),
    launch: async () => {
      throw new BrowserLaunchFailure(async () => {
        if (!clean) throw new Error('fixture cleanup failed');
      });
    },
  });
  service.track(session(), 'g1');
  await expect(service.bot('one', 'g1', { type: 'list' })).rejects.toThrow();
  await expect(service.close()).rejects.toThrow(/cleanup/);
  clean = true;
  await service.close();
});
