import { once } from 'node:events';

import WebSocket from 'ws';

import type { SnapshotEvent } from '../../src/shared/apiTypes.ts';

export function containsReply(frame: SnapshotEvent, text: string): boolean {
  const messages =
    frame.type === 'change'
      ? frame.change.messages
      : frame.type === 'snapshot'
        ? frame.view.messages
        : [];
  return Boolean(
    messages?.some(
      (message) => message.role === 'assistant' && JSON.stringify(message.content).includes(text),
    ),
  );
}

type Waiter = {
  predicate(frame: SnapshotEvent): boolean;
  resolve(frame: SnapshotEvent): void;
  reject(error: Error): void;
};

export async function connectEvents(url: string, sessionId: string) {
  const address = new URL('/api/ui/events', url);
  address.protocol = 'ws:';
  address.searchParams.set('session_id', sessionId);
  const socket = new WebSocket(address);
  const frames: Array<SnapshotEvent> = [];
  const waiting = new Set<Waiter>();
  let failure: Error | undefined;

  function fail(error: Error): void {
    failure = error;
    for (const waiter of waiting) waiter.reject(error);
  }

  socket.on('error', fail);
  socket.on('close', () => fail(new Error('WebSocket closed before the expected frame')));
  socket.on('message', (data) => {
    try {
      const frame = JSON.parse(data.toString()) as SnapshotEvent;
      frames.push(frame);
      for (const waiter of waiting) if (waiter.predicate(frame)) waiter.resolve(frame);
    } catch (error) {
      fail(error instanceof Error ? error : new Error('Invalid WebSocket frame'));
      socket.terminate();
    }
  });

  try {
    await once(socket, 'open', { signal: AbortSignal.timeout(5000) });
  } catch (error) {
    socket.terminate();
    throw error;
  }

  return {
    frames,
    socket,
    waitFor(predicate: Waiter['predicate']): Promise<SnapshotEvent> {
      const found = frames.find(predicate);
      if (found) return Promise.resolve(found);
      if (failure) return Promise.reject(failure);
      return new Promise((resolve, reject) => {
        const deadline = setTimeout(
          () => waiter.reject(new Error('Expected WebSocket frame not received')),
          5000,
        );
        function finish() {
          clearTimeout(deadline);
          waiting.delete(waiter);
        }
        const waiter: Waiter = {
          predicate,
          resolve(frame) {
            finish();
            resolve(frame);
          },
          reject(error) {
            finish();
            reject(error);
          },
        };
        waiting.add(waiter);
      });
    },
    close() {
      socket.terminate();
    },
  };
}
