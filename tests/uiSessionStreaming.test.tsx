// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { api } from '../src/ui/api.ts';
import type { Snapshot } from '../src/shared/apiTypes.ts';
import { useSession } from '../src/ui/hooks/useSession.ts';
import { socketReads, sessionView, TestSocket } from './uiFixtures.ts';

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
  const reads = vi.spyOn(socketReads, 'snapshot').mockResolvedValue(baseline);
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
  expect(result.current.snapshot?.view.messages).toEqual(baseline.view.messages);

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

test('waits for the socket baseline before applying consecutive realtime changes', async () => {
  const reads = vi.spyOn(api, 'snapshot').mockRejectedValue(new Error('HTTP forbidden'));
  const { result } = renderHook(() => useSession('chat'));
  const socket = TestSocket.instances[0]!;
  expect(result.current.snapshot).toBeNull();
  act(() => {
    socket.emit({ type: 'snapshot', sequence: 10, view: sessionView() });
    socket.emit({ type: 'change', sequence: 11, change: { fields: { title: 'Latest' } } });
  });
  expect(result.current.snapshot?.sequence).toBe(11);
  expect(result.current.snapshot?.view.title).toBe('Latest');
  expect(socket.sent).toEqual([]);
  expect(reads).not.toHaveBeenCalled();
});
