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

function pendingSnapshot() {
  let resolve!: (value: Snapshot) => void;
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
  vi.useRealTimers();
});

test('coalesces invalidations into serialized HTTP reads without losing updates received during a read', async () => {
  const first = pendingSnapshot();
  const second = pendingSnapshot();
  const latest = {
    ...snapshot(32),
    view: sessionView({
      editor_text: { id: '31:editor', text: 'Latest draft' },
      title: 'Latest title',
    }),
  };
  const reads = vi
    .spyOn(api, 'snapshot')
    .mockResolvedValueOnce(snapshot(0))
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
    .mockResolvedValue(latest);
  const { result } = renderHook(() => useSession('chat'));

  await waitFor(() => expect(result.current.snapshot?.sequence).toBe(0));

  const socket = TestSocket.instances[0]!;

  act(() => {
    socket.onopen?.();

    for (let sequence = 1; sequence <= 30; sequence++)
      socket.emit({ type: 'resync', session_id: 'chat', sequence });
  });

  expect(reads).toHaveBeenCalledTimes(2);

  await act(async () => {
    first.resolve(snapshot(1));
  });

  expect(reads).toHaveBeenCalledTimes(3);

  act(() => {
    socket.emit({ type: 'resync', sequence: 31 });
    socket.emit({ type: 'resync', sequence: 32 });
  });

  expect(reads).toHaveBeenCalledTimes(3);

  await act(async () => {
    second.resolve(snapshot(30));
  });
  await waitFor(() => expect(result.current.snapshot).toEqual(latest));

  expect(reads).toHaveBeenCalledTimes(4);

  act(() => socket.emit({ type: 'resync', sequence: 32 }));

  expect(reads).toHaveBeenCalledTimes(4);
  expect(result.current.connection).toBe('live');
  expect(result.current.error).toBe('');
  expect(TestSocket.instances).toHaveLength(1);
});

test('ignores stale HTTP responses after a newer full snapshot and aborts reads on unmount', async () => {
  const pending = pendingSnapshot();
  const reads = vi
    .spyOn(api, 'snapshot')
    .mockResolvedValueOnce(snapshot(0))
    .mockReturnValue(pending.promise);
  const { result, unmount } = renderHook(() => useSession('chat'));

  await waitFor(() => expect(result.current.snapshot?.sequence).toBe(0));

  const socket = TestSocket.instances[0]!;

  act(() => {
    socket.emit({ type: 'resync', sequence: 1 });
    socket.emit({ type: 'snapshot', ...snapshot(2) });
  });
  await act(async () => {
    pending.resolve(snapshot(1));
  });

  expect(result.current.snapshot?.sequence).toBe(2);

  act(() => socket.emit({ type: 'resync', sequence: 3, session_id: 'anotherChat' }));

  expect(reads).toHaveBeenCalledTimes(2);

  unmount();

  expect(reads.mock.calls[1]![1]?.aborted).toBe(true);
  expect(socket.closed).toBe(true);
});

test('a reconnect accepts restarted sequences and discards a response from the old connection', async () => {
  vi.useFakeTimers();

  const old = pendingSnapshot();
  const reads = vi
    .spyOn(api, 'snapshot')
    .mockResolvedValueOnce(snapshot(100))
    .mockReturnValueOnce(old.promise)
    .mockResolvedValue(snapshot(0));
  const { result } = renderHook(() => useSession('chat'));

  await act(async () => {});

  expect(result.current.snapshot?.sequence).toBe(100);

  act(() => TestSocket.instances[0]!.onopen?.());
  act(() => TestSocket.instances[0]!.onclose?.());
  act(() => {
    vi.advanceTimersByTime(1000);
  });

  const current = TestSocket.instances[1]!;

  act(() => {
    current.onopen?.();
    current.emit({ type: 'resync', sequence: 0 });
  });

  expect(reads).toHaveBeenCalledTimes(2);

  await act(async () => {
    old.resolve(snapshot(101));
  });

  expect(result.current.snapshot?.sequence).toBe(0);
  expect(result.current.connection).toBe('live');
  expect(reads).toHaveBeenCalledTimes(3);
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

test('valid large history stays live on a real WebSocket and subsequent changes reach the UI through HTTP', async () => {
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

  const reads = vi.spyOn(api, 'snapshot').mockImplementation(async (id, signal) => {
    const response = await fetch(`${address}/api/ui/sessions/${id}/snapshot`, { signal });

    expect(response.status).toBe(200);

    return response.json() as Promise<Snapshot>;
  });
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
  await waitFor(() => expect(result.current.snapshot?.view.messages).toHaveLength(400), {
    timeout: 10_000,
  });
  await waitFor(() => expect(result.current.connection).toBe('live'));

  expect(result.current.snapshot?.view.messages[399]?.content).toBe(content);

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
  await waitFor(() => expect(result.current.snapshot?.view.messages).toHaveLength(401), {
    timeout: 10_000,
  });

  expect(result.current.snapshot?.view.messages[400]?.content).toBe('Arrived after subscription');
  expect(frames.map((frame) => JSON.parse(frame))).toContainEqual({
    type: 'resync',
    sequence: result.current.snapshot?.sequence,
    session_id: session.id,
  });
  expect(frames.every((frame) => Buffer.byteLength(frame) < 128)).toBe(true);
  expect(reads.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(subscribe).toHaveBeenCalledOnce();
  expect(socket.readyState).toBe(WebSocket.OPEN);
  expect(result.current.error).toBe('');

  const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));

  unmount();
  await closed;

  expect(app.websocketServer.clients.size).toBe(0);
  expect(unsubscribed).toHaveBeenCalledOnce();
});
