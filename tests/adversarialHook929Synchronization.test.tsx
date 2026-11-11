// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { Snapshot } from '../src/shared/apiTypes.ts';
import { useSession } from '../src/ui/hooks/useSession.ts';
import { socketReads, sessionView, TestSocket } from './uiFixtures.ts';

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

test('a delayed equal WS snapshot does not discard merged history', async () => {
  vi.spyOn(socketReads, 'snapshot')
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
    .spyOn(socketReads, 'snapshot')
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
  vi.spyOn(socketReads, 'snapshot')
    .mockResolvedValueOnce(page(50, 100))
    .mockReturnValueOnce(older.promise);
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
  vi.spyOn(socketReads, 'snapshot')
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
      .spyOn(socketReads, 'snapshot')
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
  vi.spyOn(socketReads, 'snapshot')
    .mockResolvedValueOnce(page(50, 100))
    .mockReturnValueOnce(older.promise);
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
  expect(result.current.historyError).toBe('');
});

test.each(['resolve', 'reject'] as const)(
  'a pending older-page %s cannot modify a newer replacement baseline',
  async (outcome) => {
    const older = deferred();
    vi.spyOn(socketReads, 'snapshot')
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
