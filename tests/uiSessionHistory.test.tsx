// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { Snapshot } from '../src/shared/apiTypes.ts';
import { useSession } from '../src/ui/hooks/useSession.ts';
import { prependHistory } from '../src/ui/hooks/sessionHistory.ts';
import { socketReads, sessionView, TestSocket } from './uiFixtures.ts';

function page(start: number, end: number, sequence = 10): Snapshot {
  return {
    sequence,
    history: { start, end, total: 100 },
    view: sessionView({
      messages: Array.from({ length: end - start }, (_, index) => ({
        role: 'user',
        content: `Message ${start + index}`,
      })),
    }),
  };
}

function pendingPage() {
  let resolve!: (value: Snapshot) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<Snapshot>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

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
  const older = pendingPage();
  const latest = page(50, 100);
  const reads = vi
    .spyOn(socketReads, 'snapshot')
    .mockResolvedValueOnce(latest)
    .mockReturnValueOnce(older.promise)
    .mockResolvedValue(page(0, 25));
  const { result } = renderHook(() => useSession('chat'));
  await waitFor(() => expect(result.current.snapshot).toMatchObject(latest));

  expect(reads).toHaveBeenCalledExactlyOnceWith('chat', expect.any(AbortSignal));
  const url = new URL(TestSocket.instances[0]!.url);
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
  expect(result.current.snapshot?.view.messages.map((message) => message.content)).toEqual(
    page(25, 100).view.messages.map((message) => message.content),
  );
  expect(result.current.loadingOlder).toBe(false);
  await act(async () => result.current.loadOlder());
  expect(reads).toHaveBeenLastCalledWith('chat', expect.any(AbortSignal), 25);
  expect(result.current.snapshot?.view.messages).toHaveLength(100);
  await act(async () => result.current.loadOlder());
  expect(reads).toHaveBeenCalledTimes(3);
});

test('rejects a stale page after a live revision and lets the user retry without losing live state', async () => {
  const older = pendingPage();
  vi.spyOn(socketReads, 'snapshot')
    .mockResolvedValueOnce(page(50, 100))
    .mockReturnValueOnce(older.promise)
    .mockResolvedValue(page(0, 50, 11));
  const { result } = renderHook(() => useSession('chat'));
  await waitFor(() => expect(result.current.snapshot?.sequence).toBe(10));
  act(() => {
    void result.current.loadOlder();
  });
  act(() =>
    TestSocket.instances[0]!.emit({
      type: 'change',
      sequence: 11,
      change: { fields: { title: 'Live title' } },
    }),
  );
  await act(async () => older.resolve(page(0, 50)));
  expect(result.current.snapshot?.history?.start).toBe(50);
  expect(result.current.snapshot?.view.title).toBe('Live title');
  expect(result.current.historyError).toContain('conversation changed');
  await act(async () => result.current.loadOlder());
  expect(result.current.snapshot?.history?.start).toBe(0);
  expect(result.current.snapshot?.view.title).toBe('Live title');
  expect(result.current.historyError).toBe('');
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
    const older = pendingPage();
    const reads = vi
      .spyOn(socketReads, 'snapshot')
      .mockResolvedValueOnce(page(50, 100))
      .mockReturnValueOnce(older.promise)
      .mockResolvedValue(page(0, 2, 1));
    const { result, rerender, unmount } = renderHook(({ id }) => useSession(id), {
      initialProps: { id: 'chat' },
    });
    await waitFor(() => expect(result.current.snapshot?.sequence).toBe(10));
    act(() => {
      void result.current.loadOlder();
    });
    const signal = reads.mock.calls[1]![1]!;
    rerender({ id: 'other' });
    await waitFor(() => expect(result.current.snapshot?.sequence).toBe(1));
    expect(signal.aborted).toBe(true);
    expect(TestSocket.instances[0]!.closed).toBe(true);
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
  const older = pendingPage();
  vi.spyOn(socketReads, 'snapshot')
    .mockResolvedValueOnce(page(50, 100))
    .mockReturnValueOnce(older.promise)
    .mockResolvedValue({
      ...page(50, 100),
      view: { ...page(50, 100).view, title: 'New connection' },
    });
  const { result } = renderHook(() => useSession('chat'));
  await waitFor(() => expect(result.current.snapshot?.sequence).toBe(10));
  act(() => {
    void result.current.loadOlder();
  });
  vi.useFakeTimers();
  act(() => TestSocket.instances[0]!.onclose?.());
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
  const reads = vi
    .spyOn(socketReads, 'snapshot')
    .mockResolvedValueOnce(page(50, 100))
    .mockRejectedValueOnce(new Error('Page unavailable'))
    .mockResolvedValue(page(0, 50));
  const { result } = renderHook(() => useSession('chat'));
  await waitFor(() => expect(result.current.snapshot?.sequence).toBe(10));
  await act(async () => result.current.loadOlder());
  expect(result.current.historyError).toBe('Page unavailable');
  expect(result.current.loadingOlder).toBe(false);
  expect(result.current.snapshot?.history?.start).toBe(50);
  await act(async () => result.current.loadOlder());
  expect(reads.mock.calls.slice(1).map((call) => call[2])).toEqual([50, 50]);
  expect(result.current.snapshot?.history?.start).toBe(0);
  expect(result.current.historyError).toBe('');
});
