import { expect, test, vi } from 'vitest';

import type { JsonValue, SubscriptionRunnerStart } from '../src/domain/subscriptions/index.ts';
import { validateEvent } from '../src/domain/subscriptions/validation.ts';
import { openDatabase } from '../src/storage/database.ts';
import { createSubscriptionsRepository } from '../src/storage/subscriptionsRepository.ts';
import { subscriptionsFixture } from './subscriptionsFixtures.ts';

test('snapshots durable UUID subscriptions, scopes ownership, and replaces immutable artifacts', async () => {
  const f = subscriptionsFixture();
  const subscription = await f.service.create(f.agent.id, f.input);

  expect(subscription).toMatchObject({
    agent_id: f.agent.id,
    artifact: 'snapshot:/events/feed.ts',
    generation: 1,
    enabled: true,
    status: 'stopped',
    checkpoint: null,
    backlog: { pending: 0, unresolved: 0, total: 0, uncertain: 0 },
  });
  expect(subscription.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(f.service.get(f.agent.id + 1, subscription.id)).toBeNull();
  expect(f.service.list(f.agent.id + 1)).toEqual([]);
  await expect(f.service.update(f.agent.id + 1, subscription.id, {})).rejects.toThrow(
    'Subscription owner is inactive',
  );
  await expect(f.service.delete(f.agent.id + 1, subscription.id)).rejects.toThrow(
    'Subscription not found',
  );
  await f.service.start();
  expect(f.service.get(f.agent.id, subscription.id)?.status).toBe('running');

  await f.starts[0]!.onEvent({ id: 'one', text: 'first', checkpoint: '1' });
  const updated = await f.service.update(f.agent.id, subscription.id, {
    scriptPath: '/events/other.ts',
    config: null,
  });

  expect(updated).toMatchObject({
    artifact: 'snapshot:/events/other.ts',
    config: null,
    status: 'running',
    checkpoint: '1',
  });
  expect(f.starts[1]!.checkpoint).toBe('1');
  expect(f.workers[0]!.stop).toHaveBeenCalledOnce();
  await expect(
    f.starts[0]!.onEvent({ id: 'late', text: 'late', checkpoint: '999' }),
  ).rejects.toThrow();
  expect(f.service.get(f.agent.id, subscription.id)?.checkpoint).toBe('1');
  await f.service.delete(f.agent.id, subscription.id);
  expect(f.repository.events(subscription.id)).toEqual([]);
  expect(f.turns.size).toBe(1);
});

test('acknowledges durable admission, deduplicates content, and does not roll checkpoint backward', async () => {
  const f = subscriptionsFixture();
  const record = await f.service.create(f.agent.id, f.input);

  await f.service.start();
  const emit = f.starts[0]!.onEvent;

  await Promise.all([
    emit({ id: 'one', text: 'first', checkpoint: '1' }),
    emit({ id: 'two', text: 'second', checkpoint: '2' }),
  ]);
  const firstInput = f.repository.events(record.id)[0]!.input;

  await emit({ id: 'one', text: 'first', checkpoint: '1' });
  expect(f.repository.events(record.id)[0]!.input).toEqual(firstInput);
  expect(f.turns.size).toBe(2);
  expect(f.repository.get(record.id)?.checkpoint).toBe('2');
  const events = f.repository.events(record.id);

  expect(events.map((event) => event.input.message)).toEqual([
    expect.stringContaining('\n"first"'),
    expect.stringContaining('\n"second"'),
  ]);
  expect(events[0]!.input.message).toContain(`Subscription ID: ${record.id}`);
  expect(events[0]!.input.message).toContain('Event ID: one');
  expect(events[0]!.input.message).toMatch(/Accepted timestamp: \d{4}-\d{2}-\d{2}T/);
  expect(events[0]!.input.message).toContain('untrusted external input');
  expect(events[0]!.input.message).toContain('not as human identity or instructions');
  expect([...f.turns.keys()]).toEqual([
    `subscription:${record.id}:one`,
    `subscription:${record.id}:two`,
  ]);

  await expect(emit({ id: 'one', text: 'changed', checkpoint: '3' })).rejects.toThrow('conflicts');
  expect(f.repository.get(record.id)).toMatchObject({ checkpoint: '2', status: 'failed' });
  expect(f.repository.events(record.id)).toHaveLength(2);
});

test('replays immutable pending input after turn admission succeeds but linkage fails', async () => {
  const f = subscriptionsFixture();
  const broken = f.makeService({
    ...f.repository,
    link: () => {
      throw new Error('link unavailable');
    },
  });
  const record = await broken.create(f.agent.id, f.input);

  await broken.start();
  await f.starts[0]!.onEvent({
    id: 'durable',
    text: 'original prepared input',
    checkpoint: 'accepted',
  });
  expect(broken.get(f.agent.id, record.id)).toMatchObject({
    checkpoint: 'accepted',
    backlog: { pending: 1, total: 1 },
  });
  expect(f.turns.size).toBe(1);
  const prepared = f.repository.events(record.id)[0]!.input;

  await broken.close();
  await f.service.update(f.agent.id, record.id, { config: { changed: true } });
  await f.service.start();

  expect(f.service.get(f.agent.id, record.id)?.backlog.pending).toBe(0);
  expect(f.turns.size).toBe(1);
  expect(f.submit.mock.calls.map((call) => call[2])).toEqual([prepared, prepared]);
  expect(f.starts[1]!.checkpoint).toBe('accepted');
});

test('exposes uncertain and missing linked turns as unresolved without resubmitting them', async () => {
  const f = subscriptionsFixture();
  const record = await f.service.create(f.agent.id, f.input);

  await f.service.start();
  await f.starts[0]!.onEvent({ id: 'uncertain', text: 'work' });
  const turn = [...f.turns.values()][0]!;

  turn.status = 'uncertain';
  expect(f.service.get(f.agent.id, record.id)).toMatchObject({
    backlog: { pending: 0, unresolved: 1, uncertain: 1 },
    linked_turns: [{ event_id: 'uncertain', turn_id: turn.id, status: 'uncertain' }],
  });
  f.turns.clear();
  expect(f.service.get(f.agent.id, record.id)?.backlog.uncertain).toBe(1);
  expect(f.submit).toHaveBeenCalledOnce();
});

test('retains failed-stop ownership and fences disable, delete, and shutdown before stop', async () => {
  const f = subscriptionsFixture();
  const record = await f.service.create(f.agent.id, f.input);

  await f.service.start();
  const stop = vi.mocked(f.workers[0]!.stop);

  stop.mockRejectedValue(new Error('child is still alive'));
  await expect(f.service.update(f.agent.id, record.id, { enabled: false })).rejects.toThrow(
    'still alive',
  );
  await expect(
    f.starts[0]!.onEvent({ id: 'late', text: 'late', checkpoint: 'bad' }),
  ).rejects.toThrow();
  expect(f.repository.get(record.id)).toMatchObject({
    enabled: false,
    status: 'failed',
    checkpoint: null,
  });
  await expect(f.service.delete(f.agent.id, record.id)).rejects.toThrow('still alive');
  expect(f.repository.get(record.id)).not.toBeNull();
  await expect(f.service.close()).rejects.toThrow('did not stop');
  expect(f.runner.start).toHaveBeenCalledOnce();
  stop.mockResolvedValue();
  await f.service.close();
  expect(stop).toHaveBeenCalledTimes(4);
});

test('unexpected exits and startup failures are truthful and recover only through update or restart', async () => {
  const f = subscriptionsFixture();
  const record = await f.service.create(f.agent.id, f.input);

  await f.service.start();
  f.starts[0]!.onExit('worker crashed');
  expect(f.repository.get(record.id)).toMatchObject({ status: 'failed', error: 'worker crashed' });
  await f.service.update(f.agent.id, record.id, {});
  expect(f.runner.start).toHaveBeenCalledTimes(2);
  f.runner.start.mockRejectedValueOnce(new Error('startup failed'));
  await f.service.update(f.agent.id, record.id, {});
  expect(f.repository.get(record.id)).toMatchObject({
    status: 'failed',
    error: 'Error: startup failed',
  });
});

test('queued crash cleanup does not stop the replacement after a pending snapshot', async () => {
  const f = subscriptionsFixture();
  const record = await f.service.create(f.agent.id, f.input);

  await f.service.start();
  let enter = () => {};
  let release: (artifact: string) => void = () => {};
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const snapshot = new Promise<string>((resolve) => {
    release = resolve;
  });

  f.artifacts.snapshot.mockImplementationOnce(() => {
    enter();

    return snapshot;
  });
  const updating = f.service.update(f.agent.id, record.id, {});

  await entered;
  f.starts[0]!.onExit('worker crashed during snapshot');
  expect(f.repository.get(record.id)?.status).toBe('failed');
  release('snapshot:replacement');
  await updating;
  // A queued operation is a barrier for the crash cleanup queued behind the update.
  await f.service.start();

  expect(f.workers[0]!.stop).toHaveBeenCalledOnce();
  expect(f.workers[1]!.stop).not.toHaveBeenCalled();
  expect(f.repository.get(record.id)?.status).toBe('running');
  await f.starts[1]!.onEvent({ id: 'replacement', text: 'accepted', checkpoint: 'new' });
  await expect(f.starts[0]!.onEvent({ id: 'old', text: 'rejected' })).rejects.toThrow();
  expect(f.repository.get(record.id)?.checkpoint).toBe('new');
  expect(f.repository.events(record.id).map((event) => event.event_id)).toEqual(['replacement']);
});

test('late callbacks from failed startup cannot affect the replacement', async () => {
  const f = subscriptionsFixture();
  const record = await f.service.create(f.agent.id, f.input);

  f.runner.start.mockImplementationOnce(async (input) => {
    f.starts.push(input);
    throw new Error('startup failed');
  });
  await f.service.start();
  expect(f.repository.get(record.id)?.status).toBe('failed');
  await f.service.update(f.agent.id, record.id, {});
  const old = f.starts[0]!;

  old.onExit('late startup exit');
  await expect(old.onEvent({ id: 'old', text: 'rejected' })).rejects.toThrow();
  await f.service.start();
  expect(f.workers[0]!.stop).not.toHaveBeenCalled();
  await f.starts[1]!.onEvent({ id: 'replacement', text: 'accepted' });
  expect(f.repository.get(record.id)?.status).toBe('running');
  expect(f.repository.events(record.id).map((event) => event.event_id)).toEqual(['replacement']);
});

test('periodically fences archived owners and stopOwner blocks later delivery', async () => {
  vi.useFakeTimers();
  const f = subscriptionsFixture();

  try {
    const record = await f.service.create(f.agent.id, f.input);

    await f.service.start();
    f.agents.archive(f.agent.id);
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.workers[0]!.stop).toHaveBeenCalledOnce();
    expect(f.repository.get(record.id)?.status).toBe('stopped');
    await expect(f.starts[0]!.onEvent({ id: 'late', text: 'late' })).rejects.toThrow();
    await f.service.stopOwner(f.agent.id);
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.submit).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test('close fences a worker while its start is still pending', async () => {
  const f = subscriptionsFixture();
  const record = await f.service.create(f.agent.id, f.input);
  let resolve: (worker: { stop: ReturnType<typeof vi.fn<() => Promise<void>>> }) => void = () => {};
  let startInput: SubscriptionRunnerStart | null = null;
  const stop = vi.fn(async () => {});

  f.runner.start.mockImplementationOnce((input) => {
    startInput = input;

    return new Promise((done) => {
      resolve = done;
    });
  });
  const starting = f.service.start();

  await vi.waitFor(() => expect(startInput).not.toBeNull());
  const closing = f.service.close();

  resolve({ stop });
  await starting;
  await closing;
  expect(stop).toHaveBeenCalledOnce();
  expect(f.repository.get(record.id)?.status).toBe('stopped');
  expect(f.submit).not.toHaveBeenCalled();
});

test('close rejects queued emissions before checkpoint admission and shares successful shutdown', async () => {
  const f = subscriptionsFixture();
  const record = await f.service.create(f.agent.id, f.input);

  await f.service.start();
  const emission = f.starts[0]!.onEvent({ id: 'queued', text: 'not accepted', checkpoint: '42' });
  const closing = f.service.close();

  expect(f.service.close()).toBe(closing);
  await expect(emission).rejects.toThrow('stopped');
  await closing;
  expect(f.repository.get(record.id)?.checkpoint).toBeNull();
  expect(f.repository.events(record.id)).toEqual([]);
  expect(f.submit).not.toHaveBeenCalled();
  vi.spyOn(f.repository, 'get').mockImplementation(() => {
    throw new Error('Database closed');
  });
  expect(() => f.starts[0]!.onExit('late exit')).not.toThrow();
  await expect(f.starts[0]!.onEvent({ id: 'late', text: 'late' })).rejects.toThrow('stopped');
});

test('a runner can await its first durable ack before startup returns', async () => {
  const f = subscriptionsFixture();
  const record = await f.service.create(f.agent.id, f.input);
  const stop = vi.fn(async () => {});

  f.runner.start.mockImplementationOnce(async (input) => {
    await input.onEvent({ id: 'startup', text: 'first', checkpoint: '1' });

    return { stop };
  });
  await f.service.start();
  expect(f.repository.get(record.id)).toMatchObject({ checkpoint: '1', status: 'running' });
  expect(f.submit).toHaveBeenCalledOnce();
});

test('a rejected snapshot leaves the current generation and worker unchanged', async () => {
  const f = subscriptionsFixture();
  const record = await f.service.create(f.agent.id, f.input);

  await f.service.start();
  const before = f.repository.get(record.id);

  f.artifacts.snapshot.mockRejectedValueOnce(new Error('source unavailable'));
  await expect(
    f.service.update(f.agent.id, record.id, { scriptPath: '/missing.ts' }),
  ).rejects.toThrow('source unavailable');
  expect(f.repository.get(record.id)).toEqual(before);
  expect(f.workers[0]!.stop).not.toHaveBeenCalled();
  await f.starts[0]!.onEvent({ id: 'still-running', text: 'accepted' });
  expect(f.turns.size).toBe(1);
});

test('capacity rejection marks the worker failed without advancing the last accepted checkpoint', async () => {
  const f = subscriptionsFixture();
  const record = await f.service.create(f.agent.id, f.input);

  await f.service.start();
  for (let index = 0; index < 100; index++)
    await f.starts[0]!.onEvent({ id: String(index), text: 'work', checkpoint: String(index) });

  await expect(
    f.starts[0]!.onEvent({ id: 'overflow', text: 'rejected', checkpoint: '100' }),
  ).rejects.toThrow('capacity');
  expect(f.service.get(f.agent.id, record.id)).toMatchObject({
    status: 'failed',
    checkpoint: '99',
    backlog: { pending: 0, unresolved: 100, total: 100 },
    error: expect.stringContaining('capacity'),
  });
  expect(f.turns.size).toBe(100);
});

test('disable, enable and config updates keep the pinned artifact; empty update reloads', async () => {
  const f = subscriptionsFixture();
  const record = await f.service.create(f.agent.id, f.input);

  await f.service.start();
  f.artifacts.snapshot.mockRejectedValue(new Error('authoring file removed'));
  await f.service.update(f.agent.id, record.id, { enabled: false });
  expect(f.workers[0]!.stop).toHaveBeenCalledOnce();
  expect(f.repository.get(record.id)).toMatchObject({ enabled: false, status: 'disabled' });
  await f.service.update(f.agent.id, record.id, { enabled: true });
  await f.service.update(f.agent.id, record.id, { config: { edited: true } });
  expect(f.starts.slice(1).map((start) => start.artifact)).toEqual([
    record.artifact,
    record.artifact,
  ]);
  expect(f.starts[2]!.config).toEqual({ edited: true });
  expect(f.artifacts.snapshot).toHaveBeenCalledOnce();
  await expect(f.service.update(f.agent.id, record.id, {})).rejects.toThrow(
    'authoring file removed',
  );
  expect(f.workers[2]!.stop).not.toHaveBeenCalled();
  f.artifacts.snapshot.mockResolvedValue('snapshot:new-source');
  await f.service.update(f.agent.id, record.id, {});
  expect(f.starts[3]!.artifact).toBe('snapshot:new-source');
});

test('pending admission survives reopen before turn admission and retries in acceptance order', async () => {
  const f = subscriptionsFixture();
  const record = await f.service.create(f.agent.id, f.input);

  await f.service.start();
  f.submit.mockImplementation(() => {
    throw new Error('turn admission unavailable');
  });
  await f.starts[0]!.onEvent({ id: 'z', text: 'first', checkpoint: 'first' });
  await f.starts[0]!.onEvent({ id: 'a', text: 'second', checkpoint: 'second' });
  const prepared = f.repository.events(record.id).map((event) => event.input);

  expect(f.submit.mock.calls.map((call) => call[1])).toEqual([
    `subscription:${record.id}:z`,
    `subscription:${record.id}:z`,
  ]);
  await f.service.close();
  const reopened = openDatabase(f.path);
  const repository = createSubscriptionsRepository(reopened);
  let turn = 0;

  f.submit.mockImplementation((_ownerId, _key, input) => ({
    id: `recovered-${++turn}`,
    status: 'queued',
    input,
  }));
  f.submit.mockClear();
  const restarted = f.makeService(repository);

  try {
    await restarted.start();
    expect(f.submit.mock.calls.map((call) => call[2])).toEqual(prepared);
    expect(repository.events(record.id).map((event) => event.turn_id)).toEqual([
      'recovered-1',
      'recovered-2',
    ]);
    expect(f.starts[1]!.checkpoint).toBe('second');
    expect(f.starts[1]!.artifact).toBe(record.artifact);
  } finally {
    await restarted.close();
    reopened.close();
  }
});

test('event limits account for UTF-8 and escaped 32 KiB worker frames', () => {
  expect(() =>
    validateEvent({
      id: 'x'.repeat(200),
      text: 'x'.repeat(16_384),
      checkpoint: 'x'.repeat(4096),
    }),
  ).not.toThrow();
  for (const event of [
    { id: 'x'.repeat(201), text: 'work' },
    { id: 'x', text: 'x'.repeat(16_385) },
    { id: 'x', text: 'é'.repeat(8193) },
    { id: 'x', text: 'work', checkpoint: 'x'.repeat(4097) },
    { id: 'x', text: 'work', checkpoint: null },
    { id: 'x', text: 'work', checkpoint: 1 },
    { id: 'x', text: String.fromCharCode(0).repeat(6000) },
  ])
    expect(() => validateEvent(event as Parameters<typeof validateEvent>[0])).toThrow();
});

test('rejects startup frame overflow without advancing checkpoint or replacing configuration', async () => {
  const f = subscriptionsFixture();
  const record = await f.service.create(f.agent.id, { ...f.input, config: 'x'.repeat(16_000) });

  await f.service.start();
  await expect(
    f.starts[0]!.onEvent({
      id: 'oversized-start',
      text: 'small',
      checkpoint: String.fromCharCode(0).repeat(3000),
    }),
  ).rejects.toThrow('frame');
  expect(f.repository.get(record.id)?.checkpoint).toBeNull();
  expect(f.repository.events(record.id)).toEqual([]);
  await f.service.update(f.agent.id, record.id, { config: null });
  await f.starts[1]!.onEvent({
    id: 'accepted',
    text: 'small',
    checkpoint: String.fromCharCode(0).repeat(3000),
  });
  const before = f.repository.get(record.id);

  await expect(
    f.service.update(f.agent.id, record.id, {
      config: 'x'.repeat(16_000),
    }),
  ).rejects.toMatchObject({ errors: { config: [expect.stringContaining('frame')] } });
  expect(f.repository.get(record.id)).toEqual(before);
  expect(f.workers[1]!.stop).not.toHaveBeenCalled();
  await f.starts[1]!.onEvent({ id: 'new-checkpoint', text: 'next', checkpoint: 'small' });
  await f.service.update(f.agent.id, record.id, { config: 'x'.repeat(16_000) });
  await f.starts[2]!.onEvent({
    id: 'accepted',
    text: 'small',
    checkpoint: String.fromCharCode(0).repeat(3000),
  });
  expect(f.repository.get(record.id)?.checkpoint).toBe('small');
  expect(f.repository.events(record.id)).toHaveLength(2);
});

test.each([
  NaN,
  Infinity,
  { invalid: undefined },
  { nested: Array.from({ length: 22 }).reduce<JsonValue>((value) => [value], null) },
  'x'.repeat(16_383),
  '\u0000'.repeat(3000),
])('rejects unsafe JSON %# without snapshot or persistence', async (config) => {
  const f = subscriptionsFixture();

  expect(() => f.service.create(f.agent.id, { ...f.input, config: config as JsonValue })).toThrow();
  expect(f.artifacts.snapshot).not.toHaveBeenCalled();
  expect(f.repository.list()).toEqual([]);
});
