import { vi } from 'vitest';

import type { Snapshot, SnapshotEvent, SessionReadRequest } from '../src/ui/apiTypes.ts';

/** In-memory server reads for TestSocket. Never calls the HTTP client. */
export const socketReads = {
  snapshot: async (_id: string, _signal?: AbortSignal, _before?: number): Promise<Snapshot> => {
    throw new Error('Mock socketReads.snapshot before reading');
  },
};

/** Records UI socket instances and delivers explicit snapshot events. */
export class TestSocket {
  static instances: Array<TestSocket> = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  readyState = 1;
  sent: Array<SessionReadRequest> = [];
  controller = new AbortController();

  /**
   * Registers a socket without opening a network connection.
   * @param url - Socket endpoint requested by the UI.
   */
  constructor(public url: string) {
    TestSocket.instances.push(this);
    void Promise.resolve().then(() => {
      if (!this.closed && vi.isMockFunction(socketReads.snapshot)) {
        this.onopen?.();
        this.read({ type: 'snapshot' });
      }
    });
  }

  send(data: string) {
    const request = JSON.parse(data) as SessionReadRequest;
    this.sent.push(request);
    this.read(request);
  }

  read(request: SessionReadRequest) {
    if (!vi.isMockFunction(socketReads.snapshot)) return;

    const id = new URL(this.url).searchParams.get('session_id')!;
    const before = request.type === 'history' ? request.before : undefined;
    const result =
      before === undefined
        ? socketReads.snapshot(id, this.controller.signal)
        : socketReads.snapshot(id, this.controller.signal, before);

    void result
      .then((snapshot) =>
        this.emit({
          ...snapshot,
          type: request.type,
          ...(request.type === 'history' ? { request_id: request.request_id } : {}),
        } as SnapshotEvent),
      )
      .catch((reason: Error) =>
        this.emit({
          type: 'error',
          sequence: 0,
          error: reason.message,
          ...(request.type === 'history' ? { request_id: request.request_id } : {}),
        }),
      );
  }

  /**
   * Marks the socket as closed without dispatching callbacks.
   * @returns Nothing.
   */
  close() {
    this.closed = true;
    this.readyState = 3;
    this.controller.abort();
  }

  /**
   * Delivers a snapshot event to the registered message callback.
   * @param event - Snapshot event to serialize.
   * @returns Nothing.
   */
  emit(event: SnapshotEvent) {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(event) }));
  }
}
