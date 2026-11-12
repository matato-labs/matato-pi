// @vitest-environment jsdom
import { act, cleanup, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { prependHistory } from '../src/ui/hooks/sessionHistory.ts';
import { sessionView, TestSocket } from './uiFixtures.ts';
import { historyPage, pendingHistory } from './uiHistoryFixture.ts';

const page = (start: number, end: number, sequence = 10) =>
  historyPage(start, end, sequence, { total: 100 });

beforeEach(() => {
  TestSocket.instances = [];
  vi.stubGlobal('WebSocket', TestSocket);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('loads the latest page first and prepends older pages with one request per boundary', async () => {
  const { older, reads, result, socket } = await pendingHistory();
  const latest = page(50, 100);
  reads.mockResolvedValue(page(0, 25));
  expect(result.current.snapshot).toMatchObject(latest);

  expect(reads).toHaveBeenCalledExactlyOnceWith('chat', expect.any(AbortSignal));
  const url = new URL(socket.url);
  expect(url.searchParams.get('session_id')).toBe('chat');
  expect(url.searchParams.get('history_limit')).toBe('50');
  act(() => {
    void result.current.loadOlder();
    void result.current.loadOlder();
  });
  expect(reads).toHaveBeenCalledTimes(2);
  expect(reads).toHaveBeenLastCalledWith('chat', expect.any(AbortSignal), 50);
  expect(result.current.loadingOlder).toBe(true);
  await act(async () => older.resolve(page(25, 50)));

  expect(result.current.snapshot?.history).toEqual({ start: 25, end: 100, total: 100 });
  expect(result.current.snapshot?.view.messages).toEqual(page(25, 100).view.messages);
  expect(result.current.loadingOlder).toBe(false);
  await act(async () => result.current.loadOlder());
  expect(reads).toHaveBeenLastCalledWith('chat', expect.any(AbortSignal), 25);
  const expanded = result.current.snapshot;
  expect(expanded).toMatchObject(page(0, 100));
  await act(async () => result.current.loadOlder());
  expect(reads).toHaveBeenCalledTimes(3);

  act(() => socket.emit({ type: 'snapshot', ...latest }));
  expect(result.current.snapshot).toBe(expanded);
  act(() => {
    const event = {
      type: 'change' as const,
      sequence: 11,
      change: { messages: [{ role: 'user', content: 'chat:100' }] },
    };
    socket.emit(event);
    socket.emit(event);
  });
  expect(result.current.snapshot).toMatchObject(historyPage(0, 101, 11));
});

test('does not merge duplicate, overlapping, or wrong-revision pages and preserves authoritative live fields', () => {
  const current = page(50, 100);
  expect(prependHistory(current, page(25, 75))).toBeNull();
  expect(prependHistory(current, page(0, 50, 9))).toBeNull();
  expect(prependHistory(current, { sequence: 10, view: sessionView() })).toBeNull();
  const merged = prependHistory(current, page(0, 50))!;
  expect(prependHistory(merged, page(0, 50))).toBeNull();
  expect(merged.view.messages).toHaveLength(100);
  expect(merged.view.status).toBe(current.view.status);
});

test.each(['resolve', 'reject'] as const)(
  'aborts older reads on session switch and ignores their late %s',
  async (outcome) => {
    const { older, reads, result, rerender, unmount, socket } = await pendingHistory();
    reads.mockResolvedValue(page(0, 2, 1));
    act(() => {
      void result.current.loadOlder();
    });
    const signal = reads.mock.calls[1]![1]!;
    rerender({ id: 'other' });
    await waitFor(() => expect(result.current.snapshot?.sequence).toBe(1));
    expect(signal.aborted).toBe(true);
    expect(socket.closed).toBe(true);
    await act(async () => {
      if (outcome === 'resolve') older.resolve(page(0, 50));
      else older.reject(new Error('Old failure'));
    });
    expect(result.current.snapshot).toMatchObject(page(0, 2, 1));
    expect(result.current.loadingOlder).toBe(false);
    expect(result.current.historyError).toBe('');
    unmount();
    expect(reads.mock.calls[2]![1]?.aborted).toBe(true);
  },
);

test('ignores an older page from before reconnect even when the new revision has the same sequence', async () => {
  const { older, reads, result, socket } = await pendingHistory();
  reads.mockResolvedValue({
    ...page(50, 100),
    view: { ...page(50, 100).view, title: 'New connection' },
  });
  act(() => {
    void result.current.loadOlder();
  });
  vi.useFakeTimers();
  act(() => socket.onclose?.());
  await act(async () => {
    vi.advanceTimersByTime(1000);
  });
  expect(result.current.snapshot?.view.title).toBe('New connection');
  await act(async () => older.resolve(page(0, 50)));
  expect(result.current.snapshot?.history?.start).toBe(50);
  expect(result.current.snapshot?.view.title).toBe('New connection');
  expect(result.current.historyError).toBe('');
  expect(result.current.loadingOlder).toBe(false);
});

test('reports a page failure and retries the same boundary', async () => {
  const { older, reads, result } = await pendingHistory();
  reads.mockResolvedValue(page(0, 50));
  act(() => {
    void result.current.loadOlder();
  });
  await act(async () => older.reject(new Error('Page unavailable')));
  expect(result.current.historyError).toBe('Page unavailable');
  expect(result.current.loadingOlder).toBe(false);
  expect(result.current.snapshot?.history?.start).toBe(50);
  await act(async () => result.current.loadOlder());
  expect(reads.mock.calls.slice(1).map((call) => call[2])).toEqual([50, 50]);
  expect(result.current.snapshot?.history?.start).toBe(0);
  expect(result.current.historyError).toBe('');
});
