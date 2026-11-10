// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { api } from '../src/ui/api.ts';
import type { SessionView, Snapshot } from '../src/ui/apiTypes.ts';
import { createSessionCacheWriter, readSessionCache } from '../src/ui/hooks/sessionCache.ts';
import { useSession } from '../src/ui/hooks/useSession.ts';
import { sessionView, TestSocket } from './uiFixtures.ts';

vi.mock('../src/ui/hooks/sessionCache.ts', () => ({
  readSessionCache: vi.fn(),
  createSessionCacheWriter: vi.fn(),
}));

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

beforeEach(() => {
  TestSocket.instances = [];
  vi.stubGlobal('WebSocket', TestSocket);
  vi.mocked(readSessionCache).mockReset().mockResolvedValue(null);
  vi.mocked(createSessionCacheWriter)
    .mockReset()
    .mockImplementation(() => ({
      schedule: vi.fn(),
      flush: vi.fn(),
    }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('switching IDs flushes only the previous writer and rejects its late HTTP and socket results', async () => {
  const oldRead = deferred<Snapshot>();
  const oldWriter = { schedule: vi.fn(), flush: vi.fn() };
  const newWriter = { schedule: vi.fn(), flush: vi.fn() };
  vi.mocked(createSessionCacheWriter).mockReturnValueOnce(oldWriter).mockReturnValueOnce(newWriter);
  vi.spyOn(api, 'snapshot')
    .mockReturnValueOnce(oldRead.promise)
    .mockResolvedValue({
      sequence: 0,
      view: sessionView({ title: 'New conversation' }),
    });
  const { result, rerender } = renderHook(({ id }) => useSession(id), {
    initialProps: { id: 'old' },
  });
  const oldSocket = TestSocket.instances[0]!;
  act(() => oldSocket.emit({ type: 'snapshot', sequence: 1, view: sessionView({ title: 'Old' }) }));
  rerender({ id: 'new' });
  await act(async () => {});
  await act(async () =>
    oldRead.resolve({ sequence: 999, view: sessionView({ title: 'Late old' }) }),
  );
  act(() =>
    oldSocket.emit({
      type: 'snapshot',
      sequence: 1000,
      view: sessionView({ title: 'Old socket' }),
    }),
  );

  expect(oldWriter.flush).toHaveBeenCalledOnce();
  expect(oldWriter.schedule).toHaveBeenCalledOnce();
  expect(newWriter.schedule).toHaveBeenCalledExactlyOnceWith(result.current.snapshot!.view);
  expect(result.current.snapshot?.view.title).toBe('New conversation');
});

test('fast unmount and remount discard old cache and HTTP results', async () => {
  const abandonedCache = deferred<SessionView | null>();
  const abandonedHttp = deferred<Snapshot>();
  vi.mocked(readSessionCache)
    .mockReturnValueOnce(abandonedCache.promise)
    .mockResolvedValue(sessionView({ title: 'Warm history' }));
  vi.spyOn(api, 'snapshot')
    .mockReturnValueOnce(abandonedHttp.promise)
    .mockReturnValue(new Promise(() => {}));
  const first = renderHook(() => useSession('chat'));
  first.unmount();
  const second = renderHook(() => useSession('chat'));
  await act(async () => {});
  await act(async () => {
    abandonedCache.resolve(sessionView({ title: 'Abandoned history' }));
    abandonedHttp.resolve({ sequence: 999, view: sessionView({ title: 'Abandoned fresh' }) });
  });

  expect(second.result.current.cachedView?.title).toBe('Warm history');
  expect(second.result.current.snapshot).toBeNull();
  expect(TestSocket.instances[0]!.closed).toBe(true);
});

test('late HTTP and cache reads do not replace newer streamed state or persist stale history', async () => {
  const http = deferred<Snapshot>();
  const cache = deferred<SessionView | null>();
  const writer = { schedule: vi.fn(), flush: vi.fn() };
  vi.mocked(createSessionCacheWriter).mockReturnValue(writer);
  vi.mocked(readSessionCache).mockReturnValue(cache.promise);
  vi.spyOn(api, 'snapshot').mockReturnValue(http.promise);
  const { result } = renderHook(() => useSession('chat'));
  act(() =>
    TestSocket.instances[0]!.emit({
      type: 'snapshot',
      sequence: 10,
      view: sessionView({ title: 'Streamed' }),
    }),
  );
  await act(async () => {
    http.resolve({ sequence: 2, view: sessionView({ title: 'Stale HTTP' }) });
    cache.resolve(sessionView({ title: 'Stale cache' }));
  });

  expect(result.current.snapshot?.view.title).toBe('Streamed');
  expect(writer.schedule).toHaveBeenCalledOnce();
  expect(writer.schedule.mock.calls[0]![0].title).toBe('Streamed');
});

test('reconnect accepts a lower sequence while an old-generation read is in flight', async () => {
  vi.useFakeTimers();
  const oldRead = deferred<Snapshot>();
  const newRead = deferred<Snapshot>();
  const writer = { schedule: vi.fn(), flush: vi.fn() };
  vi.mocked(createSessionCacheWriter).mockReturnValue(writer);
  const reads = vi
    .spyOn(api, 'snapshot')
    .mockReturnValueOnce(oldRead.promise)
    .mockReturnValue(newRead.promise);
  const { result } = renderHook(() => useSession('chat'));
  act(() =>
    TestSocket.instances[0]!.emit({
      type: 'snapshot',
      sequence: 900,
      view: sessionView({ title: 'Before restart' }),
    }),
  );
  act(() => TestSocket.instances[0]!.onclose?.());
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  act(() => TestSocket.instances[1]!.onopen?.());
  await act(async () =>
    oldRead.resolve({ sequence: 901, view: sessionView({ title: 'Obsolete generation' }) }),
  );
  await act(async () =>
    newRead.resolve({ sequence: 0, view: sessionView({ title: 'Restarted server' }) }),
  );

  expect(reads).toHaveBeenCalledTimes(2);
  expect(result.current.snapshot?.sequence).toBe(0);
  expect(result.current.snapshot?.view.title).toBe('Restarted server');
  expect(writer.schedule.mock.calls.map(([view]) => view.title)).toEqual([
    'Before restart',
    'Restarted server',
  ]);
});
