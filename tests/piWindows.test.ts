import * as childProcesses from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { PassThrough } from 'node:stream';

import { beforeEach, expect, test, vi } from 'vitest';

import { PiProcess } from '../src/pi/process.js';

const mocked = vi.hoisted(() => ({
  child: null as ChildProcessWithoutNullStreams | null,
  callbacks: [] as Array<(error: Error | null) => void>,
  calls: [] as Array<Array<string>>,
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof childProcesses>();

  return {
    ...actual,
    spawn: () => {
      if (!mocked.child) throw new Error('Missing mock child');

      return mocked.child;
    },
    execFile: (_file: string, args: Array<string>, callback: (error: Error | null) => void) => {
      mocked.calls.push(args);
      mocked.callbacks.push(callback);
    },
  };
});

function childProcess(): ChildProcessWithoutNullStreams {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();

  return Object.assign(new childProcesses.ChildProcess(), {
    stdin,
    stdout,
    stderr,
    pid: 12345,
    stdio: [stdin, stdout, stderr, null, null] as [
      PassThrough,
      PassThrough,
      PassThrough,
      null,
      null,
    ],
  });
}

beforeEach(() => {
  mocked.child = childProcess();
  mocked.callbacks = [];
  mocked.calls = [];
});

function runtime(onExit: (error: string) => void, onFailure: (error: string) => void) {
  return new PiProcess({
    executable: 'fixture',
    args: [],
    cwd: '.',
    environment: {},
    platform: 'win32',
    shutdownGraceMs: 1,
    onEvent: () => {},
    onExit,
    onFailure,
  });
}

test('Windows delayed taskkill rejection cannot be cleared by an already-ended child or release admission', async () => {
  const onExit = vi.fn();
  const onFailure = vi.fn();
  const pi = runtime(onExit, onFailure);

  mocked.child!.emit('exit', 0, null);
  mocked.child!.emit('close', 0, null);

  const stopping = pi.stop();
  let settled = false;

  void stopping.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await Promise.resolve();

  expect(settled).toBe(false);
  expect(onExit).not.toHaveBeenCalled();
  expect(mocked.calls).toEqual([['/PID', '12345', '/T', '/F']]);

  mocked.callbacks[0]!(new Error('taskkill denied'));

  await expect(stopping).rejects.toThrow('taskkill denied');
  await expect(pi.stop()).rejects.toThrow('taskkill denied');
  expect(mocked.calls).toHaveLength(1);
  expect(onExit).not.toHaveBeenCalled();
  expect(onFailure).toHaveBeenCalled();
});

test('Windows failed tree stop can retry while its parent is still live, without releasing ownership early', async () => {
  const onExit = vi.fn();
  const pi = runtime(onExit, () => {});
  const first = pi.stop();

  mocked.callbacks[0]!(new Error('taskkill denied'));

  await expect(first).rejects.toThrow('taskkill denied');
  expect(mocked.child!.stdin.writableEnded).toBe(false);

  const retry = pi.stop();

  expect(pi.stop()).toBe(retry);
  expect(mocked.calls).toHaveLength(2);

  mocked.child!.emit('exit', 0, null);
  mocked.child!.emit('close', 0, null);
  await Promise.resolve();

  expect(onExit).not.toHaveBeenCalled();

  mocked.callbacks[1]!(null);
  await retry;

  expect(onExit).toHaveBeenCalledOnce();
});

test('Windows explicit stop starts tree kill while parent exists and waits for cleanup before onExit', async () => {
  const onExit = vi.fn();
  const pi = runtime(onExit, () => {});
  const stopping = pi.stop();

  expect(mocked.calls).toHaveLength(1);
  expect(mocked.child!.stdin.writableEnded).toBe(false);

  mocked.child!.emit('exit', 0, null);
  mocked.child!.emit('close', 0, null);
  await Promise.resolve();

  expect(onExit).not.toHaveBeenCalled();

  mocked.callbacks[0]!(null);
  await stopping;

  expect(onExit).toHaveBeenCalledTimes(1);
  expect(mocked.calls).toHaveLength(1);
});
