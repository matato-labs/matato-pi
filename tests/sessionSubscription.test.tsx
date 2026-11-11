// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { Snapshot } from '../src/shared/apiTypes.ts';
import { useSession } from '../src/ui/hooks/useSession.ts';
import { sessionView, TestSocket } from './uiFixtures.ts';

function snapshot(sequence = 10): Snapshot {
  return {
    sequence,
    history: { start: 1, end: 2, total: 2 },
    view: sessionView({ messages: [{ role: 'user', content: 'Latest' }] }),
  };
}

function fixture() {
  const hook = renderHook(() => useSession('chat'));
  const socket = TestSocket.instances[0]!;
  act(() => socket.emit({ type: 'snapshot', ...snapshot() }));

  return { ...hook, socket };
}

beforeEach(() => {
  vi.useFakeTimers();
  TestSocket.instances = [];
  vi.stubGlobal('WebSocket', TestSocket);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('concurrent refresh callers share completion and unmount settles a later pending refresh', async () => {
  const { result, socket, unmount } = fixture();
  const settled = vi.fn();
  const first = result.current.refresh();
  const second = result.current.refresh();
  void second.then(settled);
  await Promise.resolve();

  expect(second).toBe(first);
  expect(settled).not.toHaveBeenCalled();
  expect(socket.sent).toEqual([{ type: 'snapshot' }]);
  act(() => socket.emit({ type: 'snapshot', ...snapshot(11) }));
  await first;
  expect(settled).toHaveBeenCalledOnce();
  expect(result.current.snapshot?.sequence).toBe(11);
  expect(vi.getTimerCount()).toBe(0);

  const refresh = result.current.refresh();
  unmount();
  await refresh;
  expect(vi.getTimerCount()).toBe(0);
});

test('refresh waits through recovery snapshots below the required sequence', async () => {
  const { result, socket } = fixture();
  act(() => socket.emit({ type: 'resync', sequence: 12 }));
  const refresh = result.current.refresh();
  const settled = vi.fn();
  void refresh.then(settled);
  act(() => socket.emit({ type: 'snapshot', ...snapshot(11) }));
  await Promise.resolve();

  expect(settled).not.toHaveBeenCalled();
  expect(socket.sent).toHaveLength(2);
  expect(result.current.snapshot?.sequence).toBe(10);
  act(() => socket.emit({ type: 'snapshot', ...snapshot(12) }));
  await refresh;
  expect(result.current.snapshot?.sequence).toBe(12);
});

test('stale refresh responses preserve live state and permit retry', async () => {
  const { result, socket } = fixture();
  const refresh = result.current.refresh();
  act(() => socket.emit({ type: 'snapshot', ...snapshot(9) }));
  await refresh;

  expect(result.current.snapshot?.sequence).toBe(10);
  const retry = result.current.refresh();
  expect(socket.sent).toHaveLength(2);
  act(() => socket.emit({ type: 'snapshot', ...snapshot(11) }));
  await retry;
  expect(result.current.error).toBe('');
  expect(result.current.snapshot?.sequence).toBe(11);
});

test('malformed refresh responses coalesce recovery and permit retry after timeout', async () => {
  const { result, socket } = fixture();
  const refresh = result.current.refresh();
  act(() => {
    for (let index = 0; index < 3; index++)
      socket.onmessage?.(new MessageEvent('message', { data: '{broken' }));
  });

  expect(socket.sent).toHaveLength(1);
  expect(result.current.snapshot?.sequence).toBe(10);
  expect(result.current.refresh()).toBe(refresh);
  act(() => vi.advanceTimersByTime(10000));
  await refresh;
  expect(result.current.error).toContain('timed out');
  const retry = result.current.refresh();
  expect(socket.sent).toHaveLength(2);
  act(() => socket.emit({ type: 'snapshot', ...snapshot(11) }));
  await retry;
  expect(result.current.error).toBe('');
});

test('concurrent older callers share completion and a correlated failure allows retry', async () => {
  const { result, socket } = fixture();
  let first!: Promise<void>;
  let second!: Promise<void>;
  act(() => {
    first = result.current.loadOlder();
    second = result.current.loadOlder();
  });
  const settled = vi.fn();
  void second.then(settled);
  await Promise.resolve();

  expect(second).toBe(first);
  expect(settled).not.toHaveBeenCalled();
  expect(socket.sent).toHaveLength(1);
  act(() => socket.emit({ type: 'error', sequence: 10, request_id: 99, error: 'Stale' }));
  await Promise.resolve();
  expect(settled).not.toHaveBeenCalled();
  expect(result.current.loadingOlder).toBe(true);
  expect(result.current.historyError).toBe('');
  act(() => socket.emit({ type: 'error', sequence: 10, request_id: 1, error: 'Try again' }));
  await first;
  expect(result.current.loadingOlder).toBe(false);
  expect(result.current.historyError).toBe('Try again');
  let retry!: Promise<void>;
  act(() => {
    retry = result.current.loadOlder();
    vi.advanceTimersByTime(10000);
  });
  await retry;
  expect(socket.sent).toHaveLength(2);
  expect(result.current.historyError).toContain('timed out');
  expect(result.current.loadingOlder).toBe(false);
});

test('refresh settles on server errors and failed sends without leaving pending timers', async () => {
  const { result, socket } = fixture();
  const refresh = result.current.refresh();
  act(() => socket.emit({ type: 'error', sequence: 10, error: 'Cannot read' }));
  await refresh;
  expect(result.current.error).toBe('Cannot read');
  socket.readyState = 3;
  await act(async () => result.current.refresh());
  expect(result.current.error).toContain('connection is not ready');
  expect(vi.getTimerCount()).toBe(0);
});

test('disconnect and disposal settle pending reads and ignore old socket responses', async () => {
  const { result, socket, unmount } = fixture();
  const refresh = result.current.refresh();
  act(() => socket.onclose?.());
  await refresh;
  act(() => socket.emit({ type: 'snapshot', ...snapshot(101) }));
  act(() => vi.advanceTimersByTime(1000));
  const current = TestSocket.instances[1]!;
  act(() => {
    current.onopen?.();
    current.emit({ type: 'snapshot', ...snapshot(0) });
    socket.emit({ type: 'snapshot', ...snapshot(99) });
  });
  expect(result.current.snapshot?.sequence).toBe(0);
  expect(result.current.connection).toBe('live');
  let older!: Promise<void>;
  act(() => {
    older = result.current.loadOlder();
  });
  unmount();
  await older;
  expect(current.closed).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});
