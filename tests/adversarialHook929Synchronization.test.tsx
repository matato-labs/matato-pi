// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { api } from '../src/ui/api.ts';
import type { Snapshot } from '../src/shared/apiTypes.ts';
import { useSession } from '../src/ui/hooks/useSession.ts';
import { sessionView, TestSocket } from './uiFixtures.ts';

function page(
  start: number,
  end: number,
  sequence = 10,
  { total = end, label = 'chat' }: { total?: number; label?: string } = {},
): Snapshot {
  return {
    sequence,
    history: { start, end, total },
    view: sessionView({
      title: label,
      messages: Array.from({ length: end - start }, (_, index) => ({
        role: 'user',
        content: `${label}:${start + index}`,
      })),
    }),
  };
}

function deferred() {
  let resolve!: (value: Snapshot) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<Snapshot>((done, fail) => {
    resolve = done;
    reject = fail;
  });

  return { promise, resolve, reject };
}

function expectPage(snapshot: Snapshot | null, expected: Snapshot) {
  expect(snapshot?.sequence).toBe(expected.sequence);
  expect(snapshot?.history).toEqual(expected.history);
  expect(snapshot?.view.messages).toEqual(expected.view.messages);
  expect(snapshot?.view.messages).toHaveLength(expected.history!.end - expected.history!.start);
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

test('initial HTTP before socket open is replaced by the current socket baseline and buffered append', async () => {
  const initial = deferred();
  const opened = deferred();
  const reads = vi
    .spyOn(api, 'snapshot')
    .mockReturnValueOnce(initial.promise)
    .mockReturnValueOnce(opened.promise)
    .mockResolvedValue(page(50, 101, 11));
  const { result } = renderHook(() => useSession('chat'));
  await act(async () => initial.resolve(page(50, 100)));
  expectPage(result.current.snapshot, page(50, 100));

  act(() => {
    const socket = TestSocket.instances[0]!;
    socket.onopen?.();
    socket.emit({
      type: 'change',
      sequence: 11,
      change: { messages: [{ role: 'user', content: 'chat:100' }] },
    });
    socket.emit({ type: 'snapshot', ...page(50, 100) });
  });
  expectPage(result.current.snapshot, page(50, 101, 11));
  await act(async () => opened.resolve(page(50, 100)));
  expectPage(result.current.snapshot, page(50, 101, 11));
  expect(reads).toHaveBeenCalledTimes(3);
  expect(result.current.error).toBe('');
  expect(result.current.connection).toBe('live');
});

test('socket baseline wins over an initial HTTP response from before socket open', async () => {
  const initial = deferred();
  const opened = deferred();
  const reads = vi
    .spyOn(api, 'snapshot')
    .mockReturnValueOnce(initial.promise)
    .mockReturnValueOnce(opened.promise);
  const { result } = renderHook(() => useSession('chat'));
  act(() => {
    TestSocket.instances[0]!.onopen?.();
    TestSocket.instances[0]!.emit({ type: 'snapshot', ...page(51, 101, 11) });
  });
  await act(async () => initial.resolve(page(50, 100)));
  expect(reads).toHaveBeenCalledTimes(2);
  expectPage(result.current.snapshot, page(51, 101, 11));
  await act(async () => opened.resolve(page(51, 101, 11)));
  expectPage(result.current.snapshot, page(51, 101, 11));
});

test('delayed equal-sequence initial HTTP must not discard older history already merged after the WS baseline', async () => {
  const initial = deferred();
  const opened = deferred();
  const older = deferred();
  const reads = vi
    .spyOn(api, 'snapshot')
    .mockReturnValueOnce(initial.promise)
    .mockReturnValueOnce(opened.promise)
    .mockReturnValueOnce(older.promise);
  const { result } = renderHook(() => useSession('chat'));
  act(() => {
    TestSocket.instances[0]!.onopen?.();
    TestSocket.instances[0]!.emit({ type: 'snapshot', ...page(50, 100) });
  });
  await act(async () => initial.resolve(page(50, 100)));
  expect(reads).toHaveBeenCalledTimes(2);
  act(() => {
    void result.current.loadOlder();
  });
  await act(async () => older.resolve(page(0, 50, 10, { total: 100 })));
  expectPage(result.current.snapshot, page(0, 100));

  await act(async () => opened.resolve(page(50, 100)));
  expect(result.current.snapshot?.sequence).toBe(10);
  expect(result.current.error).toBe('');
  expect(result.current.historyError).toBe('');
  expectPage(result.current.snapshot, page(0, 100));
});

test('a delayed equal-sequence refresh must not discard a page merged while refresh was pending', async () => {
  const refresh = deferred();
  const older = deferred();
  vi.spyOn(api, 'snapshot')
    .mockResolvedValueOnce(page(50, 100))
    .mockReturnValueOnce(refresh.promise)
    .mockReturnValueOnce(older.promise);
  const { result } = renderHook(() => useSession('chat'));
  await act(async () => {});
  act(() => {
    void result.current.refresh();
    void result.current.loadOlder();
  });
  await act(async () => older.resolve(page(0, 50, 10, { total: 100 })));
  expectPage(result.current.snapshot, page(0, 100));
  await act(async () => refresh.resolve(page(50, 100)));
  expectPage(result.current.snapshot, page(0, 100));
});

test('a delayed lower-sequence HTTP response cannot discard history expanded at a newer live sequence', async () => {
  const refresh = deferred();
  vi.spyOn(api, 'snapshot')
    .mockResolvedValueOnce(page(50, 100))
    .mockReturnValueOnce(refresh.promise)
    .mockResolvedValueOnce(page(0, 50, 11, { total: 101 }));
  const { result } = renderHook(() => useSession('chat'));
  await act(async () => {});
  act(() => {
    void result.current.refresh();
    TestSocket.instances[0]!.emit({
      type: 'change',
      sequence: 11,
      change: { messages: [{ role: 'user', content: 'chat:100' }] },
    });
  });
  await act(async () => result.current.loadOlder());
  expectPage(result.current.snapshot, page(0, 101, 11));
  await act(async () => refresh.resolve(page(50, 100)));
  expectPage(result.current.snapshot, page(0, 101, 11));
  expect(result.current.error).toBe('');
});

test('a delayed equal WS snapshot does not discard merged history', async () => {
  vi.spyOn(api, 'snapshot')
    .mockResolvedValueOnce(page(50, 100))
    .mockResolvedValueOnce(page(0, 50, 10, { total: 100 }));
  const { result } = renderHook(() => useSession('chat'));
  await act(async () => {});
  await act(async () => result.current.loadOlder());
  act(() => TestSocket.instances[0]!.emit({ type: 'snapshot', ...page(50, 100) }));
  expectPage(result.current.snapshot, page(0, 100));
});

test('multiple live appends while an older fetch is pending preserve the tail and make stale-page retry safe', async () => {
  const older = deferred();
  const reads = vi
    .spyOn(api, 'snapshot')
    .mockResolvedValueOnce(page(50, 100))
    .mockReturnValueOnce(older.promise)
    .mockResolvedValueOnce(page(0, 50, 13, { total: 104 }));
  const { result } = renderHook(() => useSession('chat'));
  await act(async () => {});
  act(() => {
    void result.current.loadOlder();
    void result.current.loadOlder();
    const socket = TestSocket.instances[0]!;
    socket.emit({
      type: 'change',
      sequence: 11,
      change: {
        messages: [
          { role: 'user', content: 'chat:100' },
          { role: 'user', content: 'chat:101' },
        ],
      },
    });
    socket.emit({ type: 'change', sequence: 12, change: { fields: { title: 'Live title' } } });
    socket.emit({
      type: 'change',
      sequence: 13,
      change: {
        messages: [
          { role: 'user', content: 'chat:102' },
          { role: 'user', content: 'chat:103' },
        ],
      },
    });
  });
  await act(async () => older.resolve(page(0, 50, 10, { total: 100 })));
  expectPage(result.current.snapshot, page(50, 104, 13));
  expect(result.current.snapshot?.view.title).toBe('Live title');
  expect(result.current.historyError).toContain('conversation changed');
  expect(result.current.loadingOlder).toBe(false);
  expect(reads).toHaveBeenCalledTimes(2);

  await act(async () => result.current.loadOlder());
  expectPage(result.current.snapshot, page(0, 104, 13));
  expect(result.current.snapshot?.view.title).toBe('Live title');
  expect(result.current.historyError).toBe('');
  expect(reads.mock.calls.slice(1).map((call) => call[2])).toEqual([50, 50]);
});

test('an older page captured after the live append merges once the matching delta arrives', async () => {
  const older = deferred();
  vi.spyOn(api, 'snapshot').mockResolvedValueOnce(page(50, 100)).mockReturnValueOnce(older.promise);
  const { result } = renderHook(() => useSession('chat'));
  await act(async () => {});
  act(() => {
    void result.current.loadOlder();
    TestSocket.instances[0]!.emit({
      type: 'change',
      sequence: 11,
      change: { messages: [{ role: 'user', content: 'chat:100' }] },
    });
  });
  await act(async () => older.resolve(page(0, 50, 11, { total: 101 })));
  expectPage(result.current.snapshot, page(0, 101, 11));
  expect(result.current.historyError).toBe('');
});

test('live appends after prepend retain all absolute message offsets without duplicates', async () => {
  vi.spyOn(api, 'snapshot')
    .mockResolvedValueOnce(page(50, 100))
    .mockResolvedValueOnce(page(0, 50, 10, { total: 100 }));
  const { result } = renderHook(() => useSession('chat'));
  await act(async () => {});
  await act(async () => result.current.loadOlder());
  act(() => {
    const event = {
      type: 'change' as const,
      sequence: 11,
      change: { messages: [{ role: 'user', content: 'chat:100' }] },
    };
    TestSocket.instances[0]!.emit(event);
    TestSocket.instances[0]!.emit(event);
  });
  expectPage(result.current.snapshot, page(0, 101, 11));
});

test.each([10, 11, 13])(
  'continuous partial-only updates allow an older page captured at sequence %s',
  async (pageSequence) => {
    const older = deferred();
    const reads = vi
      .spyOn(api, 'snapshot')
      .mockResolvedValueOnce(page(50, 100))
      .mockReturnValueOnce(older.promise);
    const { result } = renderHook(() => useSession('chat'));
    await act(async () => {});
    act(() => {
      void result.current.loadOlder();
      for (let sequence = 10; sequence < 14; sequence++) {
        TestSocket.instances[0]!.emit({
          type: 'change',
          sequence: sequence + 1,
          change: { partial: { blocks: { 0: { type: 'text', content: `Stream ${sequence}` } } } },
        });
      }
    });
    await act(async () => older.resolve(page(0, 50, pageSequence, { total: 100 })));
    expectPage(result.current.snapshot, page(0, 100, 14));
    expect(result.current.snapshot?.view.partial?.blocks[0]?.content).toBe('Stream 13');
    expect(result.current.historyError).toBe('');
    expect(result.current.loadingOlder).toBe(false);
    expect(reads.mock.calls.slice(1).map((call) => call[2])).toEqual([50]);
  },
);

test('partial updates cannot make an old page valid after a same-size branch replacement', async () => {
  const older = deferred();
  vi.spyOn(api, 'snapshot').mockResolvedValueOnce(page(50, 100)).mockReturnValueOnce(older.promise);
  const { result } = renderHook(() => useSession('chat'));
  await act(async () => {});
  act(() => {
    void result.current.loadOlder();
    TestSocket.instances[0]!.emit({
      type: 'snapshot',
      ...page(50, 100, 11, { total: 100, label: 'replacement' }),
    });
    TestSocket.instances[0]!.emit({
      type: 'change',
      sequence: 12,
      change: { partial: { blocks: { 0: { type: 'text', content: 'New branch' } } } },
    });
  });
  await act(async () => older.resolve(page(0, 50, 10, { total: 100 })));
  expectPage(result.current.snapshot, page(50, 100, 12, { total: 100, label: 'replacement' }));
  expect(result.current.snapshot?.view.partial?.blocks[0]?.content).toBe('New branch');
  expect(result.current.historyError).toContain('conversation changed');
});

test.each(['resolve', 'reject'] as const)(
  'a pending older-page %s cannot modify a newer replacement baseline',
  async (outcome) => {
    const older = deferred();
    vi.spyOn(api, 'snapshot')
      .mockResolvedValueOnce(page(50, 100))
      .mockReturnValueOnce(older.promise);
    const { result } = renderHook(() => useSession('chat'));
    await act(async () => {});
    act(() => {
      void result.current.loadOlder();
      TestSocket.instances[0]!.emit({
        type: 'snapshot',
        ...page(0, 3, 11, { total: 3, label: 'replacement' }),
      });
    });
    await act(async () => {
      if (outcome === 'resolve') older.resolve(page(0, 50, 10, { total: 100 }));
      else older.reject(new Error('Old page failed'));
    });
    expectPage(result.current.snapshot, page(0, 3, 11, { total: 3, label: 'replacement' }));
    expect(result.current.loadingOlder).toBe(false);
    expect(result.current.error).toBe('');
  },
);

test('resync replays buffered appends over the recovery page and rejects a pre-resync older page', async () => {
  const older = deferred();
  const recovery = deferred();
  const reads = vi
    .spyOn(api, 'snapshot')
    .mockResolvedValueOnce(page(50, 100))
    .mockReturnValueOnce(older.promise)
    .mockReturnValueOnce(recovery.promise)
    .mockResolvedValueOnce(page(1, 51, 14, { total: 102 }));
  const { result } = renderHook(() => useSession('chat'));
  await act(async () => {});
  act(() => {
    void result.current.loadOlder();
    TestSocket.instances[0]!.emit({ type: 'resync', sequence: 12 });
    TestSocket.instances[0]!.emit({
      type: 'change',
      sequence: 13,
      change: { messages: [{ role: 'user', content: 'chat:100' }] },
    });
    TestSocket.instances[0]!.emit({
      type: 'change',
      sequence: 14,
      change: { messages: [{ role: 'user', content: 'chat:101' }] },
    });
  });
  await act(async () => recovery.resolve(page(51, 100, 12)));
  expectPage(result.current.snapshot, page(51, 102, 14));
  await act(async () => older.resolve(page(0, 50, 10, { total: 100 })));
  expectPage(result.current.snapshot, page(51, 102, 14));
  expect(result.current.historyError).toContain('conversation changed');
  await act(async () => result.current.loadOlder());
  expectPage(result.current.snapshot, page(1, 102, 14));
  expect(reads).toHaveBeenCalledTimes(4);
});

test('reconnect accepts a lower restarted sequence and ignores old-socket frames and an old-generation page', async () => {
  vi.useFakeTimers();
  const older = deferred();
  vi.spyOn(api, 'snapshot')
    .mockResolvedValueOnce(page(50, 100))
    .mockResolvedValueOnce(page(50, 100))
    .mockReturnValueOnce(older.promise)
    .mockResolvedValueOnce(page(50, 100, 1, { total: 100, label: 'restart' }))
    .mockResolvedValueOnce(page(0, 50, 1, { total: 100, label: 'restart' }));
  const { result } = renderHook(() => useSession('chat'));
  await act(async () => {});
  const oldSocket = TestSocket.instances[0]!;
  await act(async () => oldSocket.onopen?.());
  expect(result.current.connection).toBe('live');
  act(() => {
    void result.current.loadOlder();
    oldSocket.onclose?.();
    vi.advanceTimersByTime(1000);
    TestSocket.instances[1]!.onopen?.();
  });
  await act(async () => {});
  act(() =>
    oldSocket.emit({ type: 'snapshot', ...page(0, 100, 99, { total: 100, label: 'obsolete' }) }),
  );
  await act(async () => older.resolve(page(0, 50, 10, { total: 100 })));
  expectPage(result.current.snapshot, page(50, 100, 1, { total: 100, label: 'restart' }));
  expect(result.current.historyError).toBe('');
  await act(async () => result.current.loadOlder());
  expectPage(result.current.snapshot, page(0, 100, 1, { total: 100, label: 'restart' }));
});

test('reconnect must allow a new older-page request without waiting for an obsolete HTTP page to settle', async () => {
  vi.useFakeTimers();
  const obsolete = deferred();
  const reads = vi
    .spyOn(api, 'snapshot')
    .mockResolvedValueOnce(page(50, 100))
    .mockResolvedValueOnce(page(50, 100))
    .mockReturnValueOnce(obsolete.promise)
    .mockResolvedValueOnce(page(50, 100, 1, { total: 100, label: 'restart' }))
    .mockResolvedValueOnce(page(0, 50, 1, { total: 100, label: 'restart' }));
  const { result } = renderHook(() => useSession('chat'));
  await act(async () => {});
  await act(async () => TestSocket.instances[0]!.onopen?.());
  expect(result.current.connection).toBe('live');
  act(() => {
    void result.current.loadOlder();
    TestSocket.instances[0]!.onclose?.();
    vi.advanceTimersByTime(1000);
    TestSocket.instances[1]!.onopen?.();
  });
  await act(async () => {});
  expectPage(result.current.snapshot, page(50, 100, 1, { total: 100, label: 'restart' }));
  expect(result.current.connection).toBe('live');
  expect(reads.mock.calls[2]![1]?.aborted).toBe(true);
  expect(result.current.loadingOlder).toBe(false);
  await act(async () => result.current.loadOlder());
  expect(reads).toHaveBeenCalledTimes(5);
  expectPage(result.current.snapshot, page(0, 100, 1, { total: 100, label: 'restart' }));
});

test.each(['resolve', 'reject'] as const)(
  'an obsolete reconnect page %s cannot clear a new page loading state',
  async (outcome) => {
    vi.useFakeTimers();
    const obsolete = deferred();
    const older = deferred();
    const reads = vi
      .spyOn(api, 'snapshot')
      .mockResolvedValueOnce(page(50, 100))
      .mockResolvedValueOnce(page(50, 100))
      .mockReturnValueOnce(obsolete.promise)
      .mockResolvedValueOnce(page(50, 100, 1, { total: 100, label: 'restart' }))
      .mockReturnValueOnce(older.promise);
    const { result } = renderHook(() => useSession('chat'));
    await act(async () => {});
    await act(async () => TestSocket.instances[0]!.onopen?.());
    act(() => {
      void result.current.loadOlder();
      TestSocket.instances[0]!.onclose?.();
      vi.advanceTimersByTime(1000);
      TestSocket.instances[1]!.onopen?.();
    });
    await act(async () => {});
    act(() => {
      void result.current.loadOlder();
    });
    expect(reads.mock.calls[2]![1]?.aborted).toBe(true);
    expect(result.current.loadingOlder).toBe(true);
    await act(async () => {
      if (outcome === 'resolve') obsolete.resolve(page(0, 50, 10, { total: 100 }));
      else obsolete.reject(new Error('Obsolete failure'));
    });
    expectPage(result.current.snapshot, page(50, 100, 1, { total: 100, label: 'restart' }));
    expect(result.current.loadingOlder).toBe(true);
    expect(result.current.historyError).toBe('');
    act(() => {
      void result.current.loadOlder();
    });
    expect(reads).toHaveBeenCalledTimes(5);
    await act(async () => older.resolve(page(0, 50, 1, { total: 100, label: 'restart' })));
    expectPage(result.current.snapshot, page(0, 100, 1, { total: 100, label: 'restart' }));
    expect(result.current.loadingOlder).toBe(false);
  },
);

test.each(['resolve', 'reject'] as const)(
  'switching sessions ignores late initial, refresh, page, and socket %s without clearing the new loading state',
  async (outcome) => {
    const oldRefresh = deferred();
    const oldPage = deferred();
    const newInitial = deferred();
    const newPage = deferred();
    const reads = vi
      .spyOn(api, 'snapshot')
      .mockResolvedValueOnce(page(50, 100))
      .mockReturnValueOnce(oldRefresh.promise)
      .mockReturnValueOnce(oldPage.promise)
      .mockReturnValueOnce(newInitial.promise)
      .mockReturnValueOnce(newPage.promise);
    const { result, rerender } = renderHook(({ id }) => useSession(id), {
      initialProps: { id: 'chat' },
    });
    await act(async () => {});
    act(() => {
      void result.current.refresh();
      void result.current.loadOlder();
    });
    const oldSocket = TestSocket.instances[0]!;
    rerender({ id: 'other' });
    expect(reads.mock.calls[1]![1]?.aborted).toBe(true);
    expect(reads.mock.calls[2]![1]?.aborted).toBe(true);
    expect(oldSocket.closed).toBe(true);
    expect(result.current.snapshot).toBeNull();
    await act(async () => newInitial.resolve(page(50, 100, 1, { total: 100, label: 'other' })));
    act(() => {
      void result.current.loadOlder();
    });
    await act(async () => {
      oldSocket.onopen?.();
      oldSocket.onclose?.();
      oldSocket.emit({ type: 'snapshot', ...page(0, 100, 99) });
      if (outcome === 'resolve') {
        oldRefresh.resolve(page(50, 100, 20));
        oldPage.resolve(page(0, 50, 10, { total: 100 }));
      } else {
        oldRefresh.reject(new Error('Obsolete refresh failed'));
        oldPage.reject(new Error('Obsolete page failed'));
      }
    });
    expectPage(result.current.snapshot, page(50, 100, 1, { total: 100, label: 'other' }));
    expect(result.current.loadingOlder).toBe(true);
    expect(result.current.error).toBe('');
    expect(result.current.historyError).toBe('');
    expect(TestSocket.instances).toHaveLength(2);
    await act(async () => newPage.resolve(page(0, 50, 1, { total: 100, label: 'other' })));
    expectPage(result.current.snapshot, page(0, 100, 1, { total: 100, label: 'other' }));
    expect(result.current.loadingOlder).toBe(false);
  },
);

test('switching sessions before the first baseline ignores its late HTTP response', async () => {
  const oldInitial = deferred();
  vi.spyOn(api, 'snapshot')
    .mockReturnValueOnce(oldInitial.promise)
    .mockResolvedValueOnce(page(50, 100, 1, { total: 100, label: 'other' }));
  const { result, rerender } = renderHook(({ id }) => useSession(id), {
    initialProps: { id: 'chat' },
  });
  rerender({ id: 'other' });
  await act(async () => {});
  await act(async () => oldInitial.resolve(page(0, 100, 90)));
  expectPage(result.current.snapshot, page(50, 100, 1, { total: 100, label: 'other' }));
  expect(result.current.error).toBe('');
});
