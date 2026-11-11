// @vitest-environment jsdom
import { appendFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { WebSocket, type RawData } from 'ws';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import * as contract from '../src/ui/api.ts';
import { api } from '../src/ui/api.ts';
import { type Snapshot } from '../src/ui/apiTypes.ts';
import { useSession } from '../src/ui/hooks/useSession.ts';
import { apiFixture } from './apiFixture.ts';
import { sessionView, TestSocket } from './uiFixtures.ts';

const snapshot = (sequence: number): Snapshot => ({ sequence, view: sessionView() });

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

test('coalesces gaps on the socket and never reads an HTTP snapshot', async () => {
  const reads = vi.spyOn(api, 'snapshot').mockRejectedValue(new Error('HTTP forbidden'));
  const { result } = renderHook(() => useSession('chat'));
  const socket = TestSocket.instances[0]!;
  act(() => socket.emit({ type: 'snapshot', ...snapshot(0) }));
  act(() => {
    for (let sequence = 1; sequence <= 30; sequence++) socket.emit({ type: 'resync', sequence });
  });
  expect(socket.sent).toEqual([{ type: 'snapshot' }]);
  act(() => socket.emit({ type: 'snapshot', ...snapshot(30) }));
  act(() => socket.emit({ type: 'change', sequence: 31, change: { fields: { title: 'Live' } } }));
  expect(result.current.snapshot?.view.title).toBe('Live');
  expect(result.current.snapshot?.sequence).toBe(31);
  expect(reads).not.toHaveBeenCalled();
});

test('a terminal oversized-value error does not start a resync or reconnect loop', () => {
  const { result } = renderHook(() => useSession('chat'));
  const socket = TestSocket.instances[0]!;
  act(() => socket.emit({ type: 'error', sequence: 0, error: 'Value exceeds limit' }));
  act(() => {
    for (let sequence = 1; sequence <= 100; sequence++)
      socket.emit({ type: 'change', sequence, change: { fields: { title: 'Blocked' } } });
  });
  expect(result.current.error).toBe('Value exceeds limit');
  expect(result.current.snapshot).toBeNull();
  expect(socket.sent).toEqual([]);
  expect(socket.closed).toBe(false);
  act(() => {
    void result.current.refresh();
  });
  expect(socket.sent).toEqual([{ type: 'snapshot' }]);
});

test('a reconnect accepts restarted sequences and rejects old socket messages', () => {
  vi.useFakeTimers();
  const { result, unmount } = renderHook(() => useSession('chat'));
  const old = TestSocket.instances[0]!;
  act(() => old.emit({ type: 'snapshot', ...snapshot(100) }));
  act(() => old.onclose?.());
  act(() => old.emit({ type: 'snapshot', ...snapshot(101) }));
  act(() => vi.advanceTimersByTime(1000));
  const current = TestSocket.instances[1]!;
  act(() => {
    current.onopen?.();
    current.emit({ type: 'snapshot', ...snapshot(0) });
    old.emit({ type: 'snapshot', ...snapshot(102) });
  });
  expect(result.current.snapshot?.sequence).toBe(0);
  expect(result.current.connection).toBe('live');
  unmount();
  expect(current.closed).toBe(true);
});

function writeLargeHistory(file: string, content: string) {
  const entries = Array.from({ length: 400 }, (_, index) =>
    JSON.stringify({
      type: 'message',
      id: `message${index}`,
      parentId: index ? `message${index - 1}` : null,
      message: { role: 'assistant', content },
    }),
  );

  writeFileSync(
    file,
    [JSON.stringify({ type: 'session', version: 3, id: 'largeHistory' }), ...entries, ''].join(
      '\n',
    ),
  );
}

test('large history and recovery use bounded snapshots on a real WebSocket without HTTP', async () => {
  const { app, sessions, services, repository, root } = await apiFixture();
  const file = join(root, 'history', 'large.jsonl');
  const content = 'x'.repeat(24_000);

  writeLargeHistory(file, content);

  expect(statSync(file).size).toBeGreaterThan(8 * 1024 * 1024);
  expect(statSync(file).size).toBeLessThan(33_554_432);

  const session = await sessions.createForAgent(
    services.agents.create({ name: 'Large history' }).id,
    { start: false },
  );

  repository.update(session.id, { session_file: file });

  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const frames: Array<string> = [];

  class LiveSocket extends WebSocket {
    constructor(url: string) {
      super(url);
      this.on('message', (data: RawData) => frames.push(data.toString()));
    }
  }

  vi.stubGlobal('WebSocket', LiveSocket);
  vi.spyOn(contract, 'eventsUrl').mockReturnValue(
    `${address.replace('http:', 'ws:')}/api/ui/events?session_id=${session.id}`,
  );

  const reads = vi.spyOn(api, 'snapshot').mockRejectedValue(new Error('HTTP forbidden'));
  const listen = sessions.subscribe;
  const unsubscribed = vi.fn();
  const subscribe = vi.spyOn(sessions, 'subscribe').mockImplementation((id, listener) => {
    const unsubscribe = listen(id, listener);

    return () => {
      unsubscribed();
      unsubscribe();
    };
  });
  const { result, unmount } = renderHook(() => useSession(session.id));

  // This reads and transfers >8 MiB; the default 1 s wait includes cold CI I/O.
  await waitFor(() => expect(result.current.snapshot?.view.messages).toHaveLength(50), {
    timeout: 10_000,
  });
  await waitFor(() => expect(result.current.connection).toBe('live'));

  expect(result.current.snapshot?.view.messages[49]?.content).toBe(content);

  const socket = [...app.websocketServer.clients][0]!;

  appendFileSync(
    file,
    JSON.stringify({
      type: 'message',
      id: 'latest',
      parentId: 'message399',
      message: { role: 'assistant', content: 'Arrived after subscription' },
    }) + '\n',
  );
  await act(async () => {
    await sessions.stop(session.id);
  });
  await waitFor(() => expect(result.current.snapshot?.view.messages).toHaveLength(50), {
    timeout: 10_000,
  });

  expect(result.current.snapshot?.view.messages[49]?.content).toBe('Arrived after subscription');
  expect(result.current.snapshot?.history).toEqual({ start: 351, end: 401, total: 401 });
  expect(frames.map((frame) => JSON.parse(frame).type)).toEqual(['snapshot', 'snapshot']);
  expect(frames.every((frame) => Buffer.byteLength(frame) < 8 * 1024 * 1024)).toBe(true);
  expect(reads).not.toHaveBeenCalled();
  expect(subscribe).toHaveBeenCalledOnce();
  expect(socket.readyState).toBe(WebSocket.OPEN);
  expect(result.current.error).toBe('');

  const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));

  unmount();
  await closed;

  expect(app.websocketServer.clients.size).toBe(0);
  expect(unsubscribed).toHaveBeenCalledOnce();
});
