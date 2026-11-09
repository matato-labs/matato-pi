// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { api } from '../src/ui/api.ts';
import type { Snapshot } from '../src/shared/apiTypes.ts';
import { useSession } from '../src/ui/hooks/useSession.ts';
import { sessionView, TestSocket } from './uiFixtures.ts';

function pendingSnapshot() {
  let resolve!: (snapshot: Snapshot) => void;
  const promise = new Promise<Snapshot>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

beforeEach(() => {
  TestSocket.instances = [];
  vi.stubGlobal('WebSocket', TestSocket);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('applies real deltas, final messages and authoritative fields without HTTP reads or replacing unchanged history', async () => {
  const baseline: Snapshot = { sequence: 0, view: sessionView({ partial: { blocks: {} } }) };
  const reads = vi.spyOn(api, 'snapshot').mockResolvedValue(baseline);
  const { result } = renderHook(() => useSession('chat'));
  await waitFor(() => expect(result.current.snapshot?.sequence).toBe(0));
  const socket = TestSocket.instances[0]!;

  act(() => {
    socket.emit({
      type: 'change',
      sequence: 1,
      change: { partial: { blocks: { 0: { type: 'text', content: 'Hello' } } } },
    });
    socket.emit({
      type: 'change',
      sequence: 2,
      change: {
        partial: {
          blocks: {
            0: { type: 'text', delta: ' world' },
            1: { type: 'thinking', content: 'Reason' },
          },
        },
      },
    });
  });

  expect(result.current.snapshot?.view.partial?.blocks[0]?.content).toBe('Hello world');
  expect(result.current.snapshot?.view.messages).toBe(baseline.view.messages);

  act(() =>
    socket.emit({
      type: 'change',
      sequence: 3,
      change: {
        messages: [{ role: 'assistant', content: 'Final' }],
        partial: { reset: true, blocks: {} },
        fields: {
          status: 'settled',
          last_run_duration: 123,
          dialog: null,
          queue: { steering: [], followUp: ['Durable'] },
        },
      },
    }),
  );

  expect(result.current.snapshot?.view.messages.at(-1)?.content).toBe('Final');
  expect(result.current.snapshot?.view.partial?.blocks).toEqual({});
  expect(result.current.snapshot?.view.last_run_duration).toBe(123);
  expect(result.current.snapshot?.view.queue?.followUp).toEqual(['Durable']);
  expect(reads).toHaveBeenCalledOnce();
});

test('replays changes received while the initial HTTP baseline is in flight', async () => {
  const pending = pendingSnapshot();
  const reads = vi.spyOn(api, 'snapshot').mockReturnValue(pending.promise);
  const { result } = renderHook(() => useSession('chat'));
  const socket = TestSocket.instances[0]!;

  act(() => {
    socket.emit({
      type: 'change',
      sequence: 11,
      change: { partial: { blocks: { 0: { type: 'text', delta: ' world' } } } },
    });
    socket.emit({ type: 'change', sequence: 12, change: { fields: { title: 'Latest' } } });
  });

  expect(result.current.snapshot).toBeNull();
  await act(async () =>
    pending.resolve({
      sequence: 10,
      view: sessionView({ partial: { blocks: { 0: { type: 'text', content: 'Hello' } } } }),
    }),
  );

  expect(result.current.snapshot?.sequence).toBe(12);
  expect(result.current.snapshot?.view.partial?.blocks[0]?.content).toBe('Hello world');
  expect(result.current.snapshot?.view.title).toBe('Latest');
  expect(reads).toHaveBeenCalledOnce();
});

test('a gap baseline replays later deltas and an older HTTP response cannot replace newer live state', async () => {
  const gap = pendingSnapshot();
  const stale = pendingSnapshot();
  const reads = vi
    .spyOn(api, 'snapshot')
    .mockResolvedValueOnce({ sequence: 0, view: sessionView() })
    .mockReturnValueOnce(gap.promise)
    .mockReturnValue(stale.promise);
  const { result } = renderHook(() => useSession('chat'));
  await waitFor(() => expect(result.current.snapshot?.sequence).toBe(0));
  const socket = TestSocket.instances[0]!;

  act(() => {
    socket.emit({
      type: 'change',
      sequence: 5,
      change: { partial: { blocks: { 0: { type: 'text', delta: ' five' } } } },
    });
    socket.emit({
      type: 'change',
      sequence: 6,
      change: { partial: { blocks: { 0: { type: 'text', delta: ' six' } } } },
    });
  });
  await act(async () =>
    gap.resolve({
      sequence: 4,
      view: sessionView({ partial: { blocks: { 0: { type: 'text', content: 'Four' } } } }),
    }),
  );

  expect(result.current.snapshot?.sequence).toBe(6);
  expect(result.current.snapshot?.view.partial?.blocks[0]?.content).toBe('Four five six');
  expect(reads).toHaveBeenCalledTimes(2);

  act(() => {
    void result.current.refresh();
  });
  act(() =>
    socket.emit({ type: 'change', sequence: 7, change: { fields: { title: 'Newer live' } } }),
  );
  await act(async () => stale.resolve({ sequence: 6, view: sessionView({ title: 'Stale HTTP' }) }));

  expect(result.current.snapshot?.sequence).toBe(7);
  expect(result.current.snapshot?.view.title).toBe('Newer live');
});

test('pending changes stay bounded and recovery never applies a delta without its baseline', async () => {
  const initial = pendingSnapshot();
  const reads = vi
    .spyOn(api, 'snapshot')
    .mockReturnValueOnce(initial.promise)
    .mockResolvedValue({ sequence: 140, view: sessionView({ title: 'Recovered' }) });
  const { result } = renderHook(() => useSession('chat'));
  const socket = TestSocket.instances[0]!;

  act(() => {
    for (let sequence = 1; sequence <= 140; sequence++)
      socket.emit({
        type: 'change',
        sequence,
        change: { fields: { title: `Update ${sequence}` } },
      });
  });
  await act(async () => initial.resolve({ sequence: 0, view: sessionView() }));
  await waitFor(() => expect(result.current.snapshot?.sequence).toBe(140));

  expect(result.current.snapshot?.view.title).toBe('Recovered');
  expect(reads).toHaveBeenCalledTimes(2);
});
