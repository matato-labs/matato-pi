import { vi } from 'vitest';

import type {
  BrowserClientMessage,
  BrowserFrame,
  BrowserServerMessage,
  BrowserState,
} from '../../src/shared/browser.ts';

export function browserState(overrides: Partial<BrowserState> = {}): BrowserState {
  return {
    sessionId: 'trip',
    generation: 'generation-one',
    browserId: 'browser-one',
    status: 'watching',
    tabs: [
      { targetId: 'tab-one', title: 'Disposable fixture', url: 'https://fixture.example/login' },
      { targetId: 'tab-two', title: 'Popup fixture', url: 'https://fixture.example/popup' },
    ],
    viewport: { width: 1280, height: 720, deviceScaleFactor: 1 },
    ...overrides,
  };
}

export function browserFrame(overrides: Partial<BrowserFrame> = {}): BrowserFrame {
  return {
    generation: 'generation-one',
    browserId: 'browser-one',
    targetId: 'tab-one',
    sequence: 1,
    capturedAt: Date.now(),
    width: 1280,
    height: 720,
    jpeg: 'ZmFrZS1waXhlbHM=',
    ...overrides,
  };
}

export function controlBrowser() {
  const original = globalThis.WebSocket;
  const sockets: Array<BrowserSocket> = [];

  class BrowserSocket {
    readyState = 1;
    onopen: (() => void) | null = null;
    onmessage: ((event: MessageEvent<string>) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    sent: Array<BrowserClientMessage> = [];

    constructor(readonly url: string) {
      sockets.push(this);
      queueMicrotask(() => {
        if (this.readyState === 1) this.onopen?.();
      });
    }

    send(data: string) {
      this.sent.push(JSON.parse(data) as BrowserClientMessage);
    }

    emit(message: BrowserServerMessage) {
      this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(message) }));
    }

    state(state = browserState(), targetId = 'tab-one', controller = false) {
      this.emit({
        type: 'state',
        state,
        targetId,
        controller,
        viewerId: `viewer-${sockets.indexOf(this)}`,
      });
    }

    frame(frame = browserFrame()) {
      this.emit({ type: 'frame', ...frame });
    }

    close() {
      this.readyState = 3;
      this.onclose?.();
    }
  }

  vi.stubGlobal('WebSocket', function (url: string) {
    return url.endsWith('/browser/view') ? new BrowserSocket(url) : new original(url);
  });
  return sockets;
}

export function loadBrowserImage(image: HTMLImageElement) {
  Object.defineProperties(image, {
    complete: { configurable: true, value: true },
    currentSrc: { configurable: true, value: image.src },
    naturalWidth: { configurable: true, value: 1280 },
    naturalHeight: { configurable: true, value: 720 },
  });
  image.dispatchEvent(new Event('load'));
}
