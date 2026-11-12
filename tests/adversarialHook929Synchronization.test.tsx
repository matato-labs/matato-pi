// @vitest-environment jsdom
import { act, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { Snapshot } from '../src/shared/apiTypes.ts';
import { TestSocket } from './socketFixtures.ts';
import { historyPage as page, pendingHistory } from './uiHistoryFixture.ts';

function expectPage(snapshot: Snapshot | null, expected: Snapshot) {
  expect(snapshot?.sequence).toBe(expected.sequence);
  expect(snapshot?.history).toEqual(expected.history);
  expect(snapshot?.view.messages).toEqual(expected.view.messages);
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

test.each([false, true])(
  'live changes (append=%s) reject stale pages without losing the tail',
  async (append) => {
    const { result, older, reads, socket } = await pendingHistory();
    const total = append ? 104 : 100;
    reads.mockResolvedValueOnce(page(0, 50, 13, { total }));
    act(() => {
      void result.current.loadOlder();
      void result.current.loadOlder();
      socket.emit({
        type: 'change',
        sequence: 11,
        change: append
          ? { messages: page(100, 102).view.messages }
          : { fields: { title: 'Live title' } },
      });
      socket.emit({ type: 'change', sequence: 12, change: { fields: { title: 'Live title' } } });
      socket.emit({
        type: 'change',
        sequence: 13,
        change: append
          ? { messages: page(102, 104).view.messages }
          : { fields: { title: 'Live title' } },
      });
    });
    await act(async () => older.resolve(page(0, 50, 10, { total: 100 })));
    expectPage(result.current.snapshot, page(50, total, 13));
    expect(result.current.snapshot?.view.title).toBe('Live title');
    expect(result.current.historyError).toContain('conversation changed');
    expect(result.current.loadingOlder).toBe(false);
    expect(reads).toHaveBeenCalledTimes(2);

    await act(async () => result.current.loadOlder());
    expectPage(result.current.snapshot, page(0, total, 13));
    expect(result.current.snapshot?.view.title).toBe('Live title');
    expect(result.current.historyError).toBe('');
    expect(reads.mock.calls.slice(1).map((call) => call[2])).toEqual([50, 50]);
  },
);

test('an older page captured after the live append merges once the matching delta arrives', async () => {
  const { result, older, socket } = await pendingHistory();
  act(() => {
    void result.current.loadOlder();
    socket.emit({
      type: 'change',
      sequence: 11,
      change: { messages: [{ role: 'user', content: 'chat:100' }] },
    });
  });
  await act(async () => older.resolve(page(0, 50, 11, { total: 101 })));
  expectPage(result.current.snapshot, page(0, 101, 11));
  expect(result.current.historyError).toBe('');
});

test.each([10, 11, 13])(
  'continuous partial-only updates allow an older page captured at sequence %s',
  async (pageSequence) => {
    const { result, older, reads, socket } = await pendingHistory();
    act(() => {
      void result.current.loadOlder();
      for (let sequence = 10; sequence < 14; sequence++) {
        socket.emit({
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
  const { result, older, socket } = await pendingHistory();
  act(() => {
    void result.current.loadOlder();
    socket.emit({
      type: 'snapshot',
      ...page(50, 100, 11, { total: 100, label: 'replacement' }),
    });
    socket.emit({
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
    const { result, older, socket } = await pendingHistory();
    act(() => {
      void result.current.loadOlder();
      socket.emit({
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
