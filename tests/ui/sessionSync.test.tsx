// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { api } from '../../src/ui/api.ts';
import type { Snapshot } from '../../src/ui/apiTypes.ts';
import { useSession } from '../../src/ui/hooks/useSession.ts';
import { snapshot, view } from '../support/ui/fixtures.ts';
import { controlSession } from '../support/ui/socket.ts';

function page(start: number, end: number, sequence = 10): Snapshot {
  return snapshot({
    sequence,
    history: { start, end, total: 4 },
    view: view({
      title: 'Current connection',
      messages: Array.from({ length: end - start }, (_, index) => ({
        role: 'user',
        content: `Message ${start + index}`,
      })),
    }),
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('applies consecutive partial and completed messages once without fetching a snapshot', () => {
  const reads = vi.spyOn(api, 'snapshot');
  const sockets = controlSession();
  const { result } = renderHook(() => useSession('trip'));
  const socket = sockets[0]!;
  expect(new URL(socket.url).searchParams.get('session_id')).toBe('trip');
  expect(new URL(socket.url).searchParams.get('history_limit')).toBe('50');
  act(() => socket.emit({ type: 'snapshot', ...page(2, 4) }));
  act(() =>
    socket.emit({
      type: 'change',
      sequence: 11,
      change: {
        fields: { status: 'working' },
        partial: { blocks: { '0': { type: 'text', content: 'Hello' } } },
      },
    }),
  );
  act(() => {
    const delta = {
      type: 'change' as const,
      sequence: 12,
      change: {
        partial: { blocks: { '0': { type: 'text' as const, delta: ' Berlin' } } },
      },
    };
    socket.emit(delta);
    socket.emit(delta);
  });
  expect(result.current.snapshot?.view.partial?.blocks['0']?.content).toBe('Hello Berlin');
  expect(result.current.snapshot?.view.status).toBe('working');
  act(() => {
    const completed = {
      type: 'change' as const,
      sequence: 13,
      change: {
        fields: { status: 'settled' as const },
        messages: [{ role: 'assistant', content: 'Hello Berlin' }],
        partial: { reset: true, blocks: {} },
      },
    };
    socket.emit(completed);
    socket.emit(completed);
  });
  expect(result.current.snapshot?.view.messages).toEqual([
    ...page(2, 4).view.messages,
    { role: 'assistant', content: 'Hello Berlin' },
  ]);
  expect(result.current.snapshot?.view.partial?.blocks).toEqual({});
  expect(result.current.snapshot?.history).toEqual({ start: 2, end: 5, total: 5 });
  expect(result.current.snapshot?.sequence).toBe(13);
  expect(result.current.snapshot?.view.status).toBe('settled');
  expect(result.current.connection).toBe('live');
  expect(socket.sent).toEqual([]);
  expect(reads).not.toHaveBeenCalled();
});

it('coalesces sequence gaps and resync requests until a sufficiently new baseline arrives', () => {
  const reads = vi.spyOn(api, 'snapshot');
  const sockets = controlSession();
  const { result } = renderHook(() => useSession('trip'));
  const socket = sockets[0]!;
  act(() => socket.emit({ type: 'snapshot', ...page(2, 4) }));
  act(() => {
    socket.emit({
      type: 'change',
      sequence: 12,
      change: { fields: { title: 'Missing baseline' } },
    });
    socket.emit({ type: 'resync', sequence: 13 });
    socket.emit({ type: 'resync', sequence: 13 });
  });
  expect(socket.sent).toEqual([{ type: 'snapshot' }]);
  expect(result.current.snapshot?.view.title).toBe('Current connection');
  act(() => socket.emit({ type: 'snapshot', ...page(2, 4, 12) }));
  expect(result.current.snapshot?.sequence).toBe(10);
  expect(socket.sent).toEqual([{ type: 'snapshot' }, { type: 'snapshot' }]);
  act(() => socket.emit({ type: 'snapshot', ...page(2, 4, 13) }));
  act(() =>
    socket.emit({ type: 'change', sequence: 14, change: { fields: { title: 'Recovered' } } }),
  );
  expect(result.current.snapshot?.sequence).toBe(14);
  expect(result.current.snapshot?.view.title).toBe('Recovered');
  expect(result.current.error).toBe('');
  expect(reads).not.toHaveBeenCalled();
});

it('fences old sockets after reconnect and rejects overlapping or stale history before a valid retry', async () => {
  vi.useFakeTimers();
  const sockets = controlSession();
  const { result, unmount } = renderHook(() => useSession('trip'));
  const old = sockets[0]!;
  act(() => old.emit({ type: 'snapshot', ...page(2, 4) }));
  act(() => {
    void result.current.loadOlder();
    void result.current.loadOlder();
  });
  expect(old.sent).toEqual([{ type: 'history', request_id: 1, before: 2, limit: 50 }]);
  act(() => old.close());
  expect(result.current.loadingOlder).toBe(false);
  expect(result.current.connection).toBe('reconnecting');
  await act(async () => vi.advanceTimersByTime(1000));
  const current = sockets[1]!;
  act(() => current.emit({ type: 'snapshot', ...page(2, 4) }));
  act(() => {
    void result.current.loadOlder();
  });
  expect(current.sent).toEqual(old.sent);
  act(() => old.emit({ type: 'history', request_id: 1, ...page(0, 2) }));
  expect(result.current.snapshot?.history?.start).toBe(2);
  expect(result.current.loadingOlder).toBe(true);
  expect(result.current.connection).toBe('live');

  act(() => current.emit({ type: 'history', request_id: 1, ...page(1, 3) }));
  expect(result.current.snapshot?.view.messages).toEqual(page(2, 4).view.messages);
  expect(result.current.historyError).toBe(
    'The conversation changed. Try loading older messages again.',
  );
  expect(result.current.loadingOlder).toBe(false);
  act(() => {
    void result.current.loadOlder();
  });
  act(() => current.emit({ type: 'history', request_id: 2, ...page(0, 2, 9) }));
  expect(result.current.snapshot?.history?.start).toBe(2);
  expect(result.current.historyError).toBe(
    'The conversation changed. Try loading older messages again.',
  );
  act(() => {
    void result.current.loadOlder();
  });
  expect(current.sent).toEqual(
    [1, 2, 3].map((requestId) => ({
      type: 'history',
      request_id: requestId,
      before: 2,
      limit: 50,
    })),
  );
  act(() => {
    const older = page(0, 2);
    older.view.title = 'Outdated page title';
    const event = { type: 'history' as const, request_id: 3, ...older };
    current.emit(event);
    current.emit(event);
  });
  expect(result.current.snapshot?.history).toEqual({ start: 0, end: 4, total: 4 });
  expect(result.current.snapshot?.view.messages).toEqual(page(0, 4).view.messages);
  expect(result.current.snapshot?.view.title).toBe('Current connection');
  expect(result.current.loadingOlder).toBe(false);
  expect(result.current.historyError).toBe('');
  unmount();
  expect(current.readyState).toBe(3);
});
