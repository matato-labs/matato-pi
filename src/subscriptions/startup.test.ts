import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it, vi } from 'vitest';

import * as processes from './process.ts';
import { createSubscriptionRunner } from './runner.ts';

afterEach(() => vi.restoreAllMocks());

it.each([
  undefined,
  'export async function run( {',
  'throw new Error("startup-secret"); export function run() {}',
  'export const run = (() => { throw new Error("run-secret"); })();',
  'await new Promise(() => {}); export function run() {}',
])('rejects startup only after the worker is confirmed stopped: %s', async (source) => {
  const directory = await mkdtemp(join(tmpdir(), 'subscription-startup-'));
  const spawned = vi.spyOn(processes, 'spawnWorker');
  const onExit = vi.fn();
  try {
    const artifact = join(directory, 'script.mjs');
    if (source !== undefined) await writeFile(artifact, source);
    await expect(
      createSubscriptionRunner().start({
        artifact,
        config: {},
        checkpoint: null,
        onEvent: async () => {},
        onExit,
      }),
    ).rejects.toThrow('Subscription worker failed');
    const child = spawned.mock.results[0].value as ReturnType<typeof processes.spawnWorker>;
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
    expect(() => process.kill(child.pid!, 0)).toThrow();
    expect(onExit).toHaveBeenCalledExactlyOnceWith('Subscription worker failed');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('keeps startup ownership after an error until close confirms cleanup', async () => {
  const child = processes.spawnWorker();
  const realKill = child.kill.bind(child);
  const kill = vi.spyOn(child, 'kill').mockReturnValue(false);
  vi.spyOn(processes, 'spawnWorker').mockReturnValue(child);
  let settled = false;
  const result = createSubscriptionRunner()
    .start({
      artifact: '/missing.mjs',
      config: {},
      checkpoint: null,
      onEvent: async () => {},
      onExit: () => {},
    })
    .finally(() => {
      settled = true;
    });
  // Observe the rejection immediately, including if the assertion fails.
  const rejection = expect(result).rejects.toThrow('Subscription worker failed');
  try {
    child.emit('error', new Error('spawn-secret'));
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(kill).toHaveBeenCalledWith('SIGKILL');
  } finally {
    kill.mockRestore();
    realKill('SIGKILL');
    await rejection;
  }
});

it('keeps the returned stop handle usable after an unconfirmed stop', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'subscription-stop-'));
  const artifact = join(directory, 'script.mjs');
  await writeFile(artifact, 'export function run() { while (true) {} }');
  const child = processes.spawnWorker();
  vi.spyOn(processes, 'spawnWorker').mockReturnValue(child);
  const worker = await createSubscriptionRunner().start({
    artifact,
    config: {},
    checkpoint: null,
    onEvent: async () => {},
    onExit: () => {},
  });
  const kill = vi.spyOn(child, 'kill').mockReturnValue(false);
  try {
    await expect(worker.stop()).rejects.toThrow('Subscription worker exit not confirmed');
    expect(child.exitCode).toBeNull();
    expect(child.signalCode).toBeNull();
  } finally {
    kill.mockRestore();
    await worker.stop();
    await rm(directory, { recursive: true, force: true });
  }
  expect(() => process.kill(child.pid!, 0)).toThrow();
});

it('handles failed spawn without waiting for an exit event or leaking details', async () => {
  const child = spawn('/nonexistent-subscription-executable', [], { stdio: 'pipe' });
  vi.spyOn(processes, 'spawnWorker').mockReturnValue(child);
  await expect(
    createSubscriptionRunner().start({
      artifact: '/missing.mjs',
      config: {},
      checkpoint: null,
      onEvent: async () => {},
      onExit: () => {},
    }),
  ).rejects.toThrow(/^Subscription worker failed$/);
  expect(child.pid).toBeUndefined();
});

it.each([
  { config: 'x'.repeat(33_000), checkpoint: null },
  { config: {}, checkpoint: '\0'.repeat(4096) },
])('rejects oversized escaped startup frames before spawning', async (context) => {
  const spawned = vi.spyOn(processes, 'spawnWorker');
  const onExit = vi.fn();
  // The checkpoint alone fits; combine it with a valid 16 KiB config to exceed the frame.
  await expect(
    createSubscriptionRunner().start({
      artifact: '/script.mjs',
      ...context,
      config: context.checkpoint ? 'x'.repeat(16_000) : context.config,
      onEvent: async () => {},
      onExit,
    }),
  ).rejects.toThrow('Subscription worker failed');
  expect(spawned).not.toHaveBeenCalled();
  expect(onExit).not.toHaveBeenCalled();
});
