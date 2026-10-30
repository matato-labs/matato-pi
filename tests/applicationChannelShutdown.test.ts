import { existsSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { startApplication } from '../src/server/bootstrap.js';
import { channelApplication, assertNextOwner } from './applicationChannelShutdownFixture.js';
import { deferred } from './channelsFixture.js';

it('two failed provider stops retain app ownership, SQLite and quarantine until a confirmed explicit retry', async () => {
  let fail = true;
  let live = false;
  const stop = vi.fn(async () => {
    if (fail) throw new Error('Fixture provider is still live');
    live = false;
  });
  const provider = {
    verify: async () => ({ id: '123' }),
    start: async () => {
      live = true;
      return stop;
    },
  };
  const { app, options, marker } = await channelApplication(provider, () => {
    fail = false;
  });
  await app.services.channels.saveIntegration('telegram', 'fixture', ['7']);
  for (let attempt = 1; attempt <= 2; attempt++) {
    await expect(app.close()).rejects.toThrow('background worker did not stop');
    expect(stop).toHaveBeenCalledTimes(attempt);
    expect(live).toBe(true);
    expect(app.services.database.sqlite.open).toBe(true);
    expect(existsSync(marker)).toBe(true);
    await expect(startApplication(options)).rejects.toThrow('Lock file is already being held');
    expect(() => app.services.channels.start()).toThrow('stop_unconfirmed');
  }
  fail = false;
  await app.close();
  expect(stop).toHaveBeenCalledTimes(3);
  expect(live).toBe(false);
  expect(existsSync(marker)).toBe(false);
  await assertNextOwner(options);
});

it('HTTP disconnect and application close share the pending stop even after the socket has closed', async () => {
  const gate = deferred<void>();
  const stop = vi.fn(() => gate.promise);
  const provider = { verify: async () => ({ id: '123' }), start: async () => stop };
  const { app, options, marker } = await channelApplication(provider, () => gate.resolve());
  const connection = await app.services.channels.saveIntegration('telegram', 'fixture', ['7']);
  const request = expect(
    fetch(`${app.url}/api/ui/connections/${connection.id}/disconnect`, { method: 'POST' }),
  ).rejects.toThrow();
  await expect.poll(() => stop.mock.calls.length).toBe(1);
  let closed = false;
  const closing = app.close().then(() => {
    closed = true;
  });
  try {
    await request;
    expect(closed).toBe(false);
    expect(app.services.database.sqlite.open).toBe(true);
    expect(existsSync(marker)).toBe(true);
    expect(stop).toHaveBeenCalledOnce();
    await expect(startApplication(options)).rejects.toThrow('Lock file is already being held');
  } finally {
    gate.resolve();
    await closing;
  }
  expect(stop).toHaveBeenCalledOnce();
  expect(existsSync(marker)).toBe(false);
});

it('HTTP provider start that resolves after shutdown is still owned, stopped and drained before SQLite closes', async () => {
  const gate = deferred<void>();
  const stop = vi.fn(async () => {});
  const start = vi.fn(async () => {
    await gate.promise;
    return stop;
  });
  const { app, options, marker } = await channelApplication({ verify: async () => ({ id: '123' }), start }, () =>
    gate.resolve(),
  );
  stop.mockImplementation(async () => {
    expect(app.services.database.sqlite.open).toBe(true);
  });
  const request = expect(
    fetch(`${app.url}/api/ui/connections`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'telegram', bot_token: 'fixture', allowed_sender_ids: ['7'] }),
    }),
  ).rejects.toThrow();
  await expect.poll(() => start.mock.calls.length).toBe(1);
  let closed = false;
  const closing = app.close().then(() => {
    closed = true;
  });
  try {
    await request;
    expect(closed).toBe(false);
    expect(app.services.database.sqlite.open).toBe(true);
    expect(existsSync(marker)).toBe(true);
    await expect(startApplication(options)).rejects.toThrow('Lock file is already being held');
  } finally {
    gate.resolve();
    await closing;
  }
  expect(stop).toHaveBeenCalledOnce();
  expect(existsSync(marker)).toBe(false);
  await assertNextOwner(options);
});

it('non-HTTP verification is drained and cannot launch a new provider after shutdown begins', async () => {
  const gate = deferred<{ id: string }>();
  const verify = vi.fn(() => gate.promise);
  const start = vi.fn(async () => async () => {});
  const { app, marker } = await channelApplication({ verify, start }, () => gate.resolve({ id: '123' }));
  const saving = expect(app.services.channels.saveIntegration('telegram', 'fixture', ['7'])).rejects.toThrow(
    'connection_closed',
  );
  await expect.poll(() => verify.mock.calls.length).toBe(1);
  let closed = false;
  const closing = app.close().then(() => {
    closed = true;
  });
  try {
    await expect.poll(() => existsSync(marker)).toBe(true);
    expect(app.services.database.sqlite.open).toBe(true);
    expect(closed).toBe(false);
  } finally {
    gate.resolve({ id: '123' });
    await saving;
    await closing;
  }
  expect(start).not.toHaveBeenCalled();
  expect(app.services.database.sqlite.open).toBe(false);
});

it('a late start with rejected stop remains retryable instead of disappearing from adapter ownership', async () => {
  const gate = deferred<void>();
  let fail = true;
  const stop = vi.fn(async () => {
    if (fail) throw new Error('Still live');
  });
  const start = vi.fn(async () => {
    await gate.promise;
    return stop;
  });
  const { app, marker } = await channelApplication({ verify: async () => ({ id: '123' }), start }, () => {
    fail = false;
    gate.resolve();
  });
  const saving = expect(app.services.channels.saveIntegration('telegram', 'fixture', ['7'])).rejects.toThrow();
  await expect.poll(() => start.mock.calls.length).toBe(1);
  const closing = expect(app.close()).rejects.toThrow('background worker did not stop');
  gate.resolve();
  await saving;
  await closing;
  expect(stop).toHaveBeenCalledOnce();
  await expect(app.close()).rejects.toThrow('background worker did not stop');
  expect(stop).toHaveBeenCalledTimes(2);
  expect(existsSync(marker)).toBe(true);
  fail = false;
  await app.close();
  expect(stop).toHaveBeenCalledTimes(3);
  expect(existsSync(marker)).toBe(false);
});
