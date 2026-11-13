import { vi } from 'vitest';

import type { SnapshotEvent } from '../../../src/ui/apiTypes.ts';
import { snapshot } from './fixtures.ts';

/** Seed the browser transport, not the session hook or rendered components. */
export function seedSession(event: SnapshotEvent = { type: 'snapshot', ...snapshot() }) {
  class SeededSocket {
    readyState = 1;
    onopen: (() => void) | null = null;
    onmessage: ((message: MessageEvent<string>) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    closed = false;

    constructor() {
      queueMicrotask(() => {
        if (this.closed) return;
        this.onopen?.();
        this.send();
      });
    }

    send() {
      queueMicrotask(() => {
        if (!this.closed)
          this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(event) }));
      });
    }

    close() {
      this.closed = true;
      this.readyState = 3;
    }
  }

  vi.stubGlobal('WebSocket', SeededSocket);
}
