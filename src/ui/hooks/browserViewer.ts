import {
  isBrowserRelease,
  type BrowserClientMessage,
  type BrowserFrame,
  type BrowserFrameScope,
  type BrowserInput,
  type BrowserServerMessage,
  type BrowserState,
} from '../../shared/browser.ts';

import { browserApi, browserViewUrl } from '../browserApi.ts';

// Secrets survive panel closure, not reloads. A new viewer can only return an old lease.
const leases = new Map<string, { secret: string; targetId: string }>();

export type BrowserView = {
  state: BrowserState | null;
  targetId: string;
  frame: BrowserFrame | null;
  liveFrame: boolean;
  connection: 'connecting' | 'connected' | 'reconnecting' | 'hidden' | 'ended';
  controller: boolean;
  displayed: number | null;
  age: number;
  pending: boolean;
  error: string;
};

const initialView = (): BrowserView => ({
  state: null,
  targetId: '',
  frame: null,
  liveFrame: false,
  connection: 'connecting',
  controller: false,
  displayed: null,
  age: 0,
  pending: false,
  error: '',
});

function scope(frame: BrowserFrame): BrowserFrameScope {
  const { generation, browserId, targetId, sequence } = frame;
  return { generation, browserId, targetId, sequence };
}

function isTerminal(state: BrowserState) {
  return ['ended', 'crashed', 'unsupported'].includes(state.status);
}

function fitsFrameLimits(frame: BrowserFrame) {
  if (frame.width !== 1280 || frame.height !== 720 || frame.jpeg.length > 666668) return false;
  const padding = frame.jpeg.endsWith('==') ? 2 : frame.jpeg.endsWith('=') ? 1 : 0;
  return !((frame.jpeg.length / 4) * 3 - padding > 500000);
}

export class BrowserViewer {
  private view = initialView();
  private readonly listeners = new Set<() => void>();
  private socket: WebSocket | null = null;
  private request: AbortController | null = null;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private clock: ReturnType<typeof setInterval> | undefined;
  private alive = false;
  private attempt = 0;
  private inputLease = '';
  private displayedFrame: BrowserFrameScope | null = null;
  private receivedAt = 0;
  private readonly pressedKeys = new Map<string, string>();
  private readonly pressedButtons = new Map<number, 'left' | 'right'>();
  private taking = false;
  private pendingTarget = '';
  private readonly retired = new Set<string>();

  constructor(private readonly sessionId: string) {}

  readonly snapshot = () => this.view;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private update(change: Partial<BrowserView>) {
    this.view = { ...this.view, ...change };
    this.listeners.forEach((listener) => listener());
  }

  private key(state = this.view.state) {
    return JSON.stringify([
      window.location.origin,
      this.sessionId,
      state?.generation,
      state?.browserId,
    ]);
  }

  readonly start = () => {
    this.alive = true;
    document.addEventListener('visibilitychange', this.visibility);
    this.clock = setInterval(() => {
      if (this.view.frame) this.update({ age: Math.max(0, performance.now() - this.receivedAt) });
    }, 1000);
    this.visibility();
  };

  readonly stop = () => {
    this.alive = false;
    document.removeEventListener('visibilitychange', this.visibility);
    clearInterval(this.clock);
    this.detach();
  };

  private readonly visibility = () => {
    this.detach();
    if (document.hidden) this.update({ connection: 'hidden' });
    else {
      this.update({ connection: this.view.frame ? 'reconnecting' : 'connecting' });
      void this.connect();
    }
  };

  private detach() {
    clearTimeout(this.retry);
    this.request?.abort();
    this.request = null;
    const socket = this.socket;
    this.send({ type: 'visible', visible: false });
    this.socket = null;
    socket?.close();
    this.inputLease = '';
    this.displayedFrame = null;
    this.clearPressed();
    this.pendingTarget = '';
    this.taking = false;
    this.update({ controller: false, displayed: null, liveFrame: false, pending: false });
  }

  private schedule(delay: number) {
    clearTimeout(this.retry);
    if (!this.alive || document.hidden) return;
    this.retry = setTimeout(() => void this.connect(), delay);
  }

  private async connect() {
    if (!this.alive || document.hidden || this.socket) return;
    const request = new AbortController();
    this.request = request;
    try {
      await this.connectViewer(request.signal);
    } catch {
      if (this.stopped(request.signal)) return;
      this.update({ connection: 'reconnecting', error: 'Browser connection unavailable.' });
      this.schedule(Math.min(8000, 500 * 2 ** this.attempt++));
    }
  }

  private stopped(signal: AbortSignal) {
    return signal.aborted || !this.alive;
  }

  private async connectViewer(signal: AbortSignal) {
    const state = await browserApi.state(this.sessionId, signal);
    if (this.stopped(signal)) return;

    this.acceptState(state);
    if (!state.browserId || !state.tabs.length || isTerminal(state)) {
      this.update({ connection: 'ended' });
      this.schedule(2000);
      return;
    }

    const admission = await browserApi.admission(this.sessionId, signal);
    if (this.stopped(signal) || document.hidden) return;
    this.openSocket(admission.token);
  }

  private openSocket(token: string) {
    const socket = new WebSocket(browserViewUrl(this.sessionId));
    this.socket = socket;
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.send({ type: 'admit', token });
    };
    socket.onmessage = (event: MessageEvent<string>) => {
      if (this.socket !== socket || !this.alive) return;
      try {
        this.receive(JSON.parse(event.data) as BrowserServerMessage);
      } catch {
        this.update({ error: 'Browser update unavailable. No action was retried.' });
      }
    };
    socket.onclose = () => this.disconnected(socket);
    socket.onerror = () => {
      socket.close();
      this.disconnected(socket);
    };
  }

  private disconnected(socket: WebSocket) {
    if (this.socket !== socket) return;
    this.socket = null;
    this.inputLease = '';
    this.pendingTarget = '';
    this.clearPressed();
    this.taking = false;
    this.update({
      connection: 'reconnecting',
      controller: false,
      displayed: null,
      liveFrame: false,
      pending: false,
    });
    this.schedule(Math.min(8000, 500 * 2 ** this.attempt++));
  }

  private acceptState(state: BrowserState, targetId?: string) {
    if (state.sessionId !== this.sessionId || this.retired.has(this.key(state))) return false;
    if (this.retirePreviousState(state) || this.shouldClearFrame(state, targetId)) {
      this.clearPressed();
      this.displayedFrame = null;
      this.update({ frame: null, displayed: null, liveFrame: false, controller: false, age: 0 });
    }
    this.update({ state, ...(targetId !== undefined ? { targetId } : {}) });
    if (state.status === 'watching' || isTerminal(state)) {
      leases.delete(this.key());
      this.inputLease = '';
    }
    return true;
  }

  private retirePreviousState(state: BrowserState) {
    const previousKey = this.key();
    if (this.key(state) === previousKey) return false;
    if (this.view.state) {
      this.retired.add(previousKey);
      leases.delete(previousKey);
      this.inputLease = '';
    }
    return true;
  }

  private shouldClearFrame(state: BrowserState, targetId?: string) {
    return (
      (targetId !== undefined && targetId !== this.view.targetId) ||
      !state.tabs.some((tab) => tab.targetId === (targetId ?? this.view.targetId)) ||
      isTerminal(state)
    );
  }

  private awaitingTarget(state: BrowserState, targetId: string) {
    return (
      this.pendingTarget &&
      targetId !== this.pendingTarget &&
      this.key(state) === this.key() &&
      state.tabs.some((tab) => tab.targetId === this.pendingTarget)
    );
  }

  private restoreTarget(state: BrowserState, targetId: string, previousTarget: string) {
    const cached = leases.get(this.key());
    const target = cached && state.status === 'disconnected' ? cached.targetId : previousTarget;
    if (target && target !== targetId) this.select(target);
  }

  private receiveState({
    state,
    targetId,
    controller,
  }: Extract<BrowserServerMessage, { type: 'state' }>) {
    const previousTarget =
      this.view.connection !== 'connected' && this.key(state) === this.key()
        ? this.view.targetId
        : '';
    if (this.awaitingTarget(state, targetId) || !this.acceptState(state, targetId)) return;
    this.pendingTarget = '';
    if (!controller) this.clearPressed();
    this.attempt = 0;
    this.update({ connection: 'connected', controller, pending: false, error: '' });
    this.restoreTarget(state, targetId, previousTarget);
  }

  private receive(message: BrowserServerMessage) {
    if (message.type === 'state') return this.receiveState(message);
    if (message.type === 'frame') return this.acceptFrame(message);
    if (message.type === 'lease') {
      if (!this.taking || message.targetId !== this.view.targetId) return;
      this.taking = false;
      leases.set(this.key(), { secret: message.lease, targetId: message.targetId });
      this.inputLease = message.lease;
      this.update({ pending: false });
      return;
    }
    if (message.type === 'ended') {
      this.clearPressed();
      leases.delete(this.key());
      this.inputLease = '';
      this.update({
        frame: null,
        liveFrame: false,
        displayed: null,
        controller: false,
        connection: 'ended',
        state: this.view.state ? { ...this.view.state, status: 'ended' } : null,
      });
      return;
    }
    this.taking = false;
    this.update({ pending: false, error: 'Browser action was not confirmed. It was not retried.' });
  }

  private matchesFrameScope(frame: BrowserFrame) {
    return (
      this.view.connection === 'connected' &&
      frame.generation === this.view.state?.generation &&
      frame.browserId === this.view.state?.browserId &&
      frame.targetId === this.view.targetId
    );
  }

  private acceptFrame(frame: BrowserFrame) {
    if (
      !this.matchesFrameScope(frame) ||
      !fitsFrameLimits(frame) ||
      !Number.isFinite(frame.capturedAt) ||
      !Number.isSafeInteger(frame.sequence) ||
      frame.sequence <= (this.view.frame?.sequence ?? 0)
    )
      return;
    this.receivedAt = performance.now();
    this.update({ frame, liveFrame: true, age: 0 });
  }

  private send(message: BrowserClientMessage) {
    if (this.socket?.readyState !== 1 || this.socket.bufferedAmount > 16_384) return false;
    try {
      this.socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  readonly displayed = (frame: BrowserFrame) => {
    if (this.view.frame !== frame || this.view.connection !== 'connected') return;
    if (this.send({ type: 'displayed', ...scope(frame) })) {
      this.displayedFrame = scope(frame);
      this.update({ displayed: frame.sequence });
    }
  };

  readonly select = (targetId: string) => {
    if (this.view.controller || !this.view.state?.tabs.some((tab) => tab.targetId === targetId))
      return;
    this.pendingTarget = targetId;
    this.displayedFrame = null;
    this.update({ targetId, frame: null, liveFrame: false, displayed: null, age: 0 });
    this.send({ type: 'select', targetId });
  };

  readonly canEdit = () =>
    !!(
      this.inputLease &&
      this.view.controller &&
      !this.view.pending &&
      this.view.state?.status === 'human-control' &&
      this.view.connection === 'connected' &&
      !document.hidden
    );

  readonly canInput = () =>
    !!(
      this.canEdit() &&
      this.view.frame &&
      this.view.liveFrame &&
      this.view.displayed === this.view.frame.sequence &&
      performance.now() - this.receivedAt <= 3000
    );

  readonly canTake = () =>
    this.view.connection === 'connected' &&
    this.view.state?.status === 'watching' &&
    !!this.view.frame &&
    this.view.liveFrame &&
    this.view.displayed === this.view.frame.sequence &&
    performance.now() - this.receivedAt <= 3000 &&
    !this.view.pending;

  readonly canDecideDialog = () =>
    this.canEdit() &&
    !!this.displayedFrame &&
    !!this.view.state?.tabs.find((tab) => tab.targetId === this.view.targetId)?.dialog;

  readonly canReturn = () =>
    this.view.connection === 'connected' &&
    leases.get(this.key())?.targetId === this.view.targetId &&
    ['human-control', 'disconnected'].includes(this.view.state?.status ?? '') &&
    !this.view.state?.tabs.find((tab) => tab.targetId === this.view.targetId)?.dialog &&
    !this.view.pending;

  readonly take = () => {
    if (!this.canTake()) return;
    this.taking = true;
    if (this.send({ type: 'take' })) this.update({ pending: true });
    else this.taking = false;
  };

  readonly returnToBot = () => {
    const lease = leases.get(this.key());
    if (lease && this.canReturn() && this.send({ type: 'return', lease: lease.secret })) {
      this.clearPressed();
      this.update({ pending: true });
    }
  };

  private clearPressed() {
    this.pressedKeys.clear();
    this.pressedButtons.clear();
  }

  readonly keyDown = (code: string, key: string, rect: DOMRect) => {
    const original = this.pressedKeys.get(code) ?? key;
    if (this.input({ kind: 'key', action: 'down', key: original }, rect))
      this.pressedKeys.set(code, original);
  };

  readonly keyUp = (code: string, rect: DOMRect) => {
    const key = this.pressedKeys.get(code);
    if (!key) return;
    this.pressedKeys.delete(code);
    if (![...this.pressedKeys.values()].includes(key))
      this.input({ kind: 'key', action: 'up', key }, rect);
  };

  readonly pointerDown = (
    id: number,
    button: 'left' | 'right',
    point: { x: number; y: number },
    rect: DOMRect,
  ) => {
    if (this.pressedButtons.has(id) || [...this.pressedButtons.values()].includes(button)) return;
    if (this.input({ kind: 'pointer', action: 'down', button, ...point }, rect))
      this.pressedButtons.set(id, button);
  };

  readonly pointerUp = (id: number, rect: DOMRect, point?: { x: number; y: number }) => {
    const button = this.pressedButtons.get(id);
    if (!button) return;
    this.pressedButtons.delete(id);
    this.input(
      { kind: 'pointer', action: point ? 'up' : 'cancel', button, ...(point ?? { x: 0, y: 0 }) },
      rect,
    );
  };

  readonly releaseHeld = (rect: DOMRect) => {
    for (const code of this.pressedKeys.keys()) this.keyUp(code, rect);
    for (const id of this.pressedButtons.keys()) this.pointerUp(id, rect);
  };

  private canSendInput(
    rect: DOMRect,
    usesDisplayedFrame: boolean,
    dialogDecision: boolean,
    receivedAt: number,
  ) {
    if (!this.canEdit()) return false;
    if (!usesDisplayedFrame && !this.canInput()) return false;
    if (dialogDecision && !this.canDecideDialog()) return false;
    if (rect.width <= 0) return false;
    return usesDisplayedFrame || !(performance.now() - receivedAt > 3000);
  }

  readonly input = (input: BrowserInput, rect: DOMRect) => {
    const release = isBrowserRelease(input);
    const dialogDecision = input.kind === 'dialog';
    const usesDisplayedFrame = release || dialogDecision;
    const frame = usesDisplayedFrame ? this.displayedFrame : this.view.frame;
    if (!frame || !this.canSendInput(rect, usesDisplayedFrame, dialogDecision, this.receivedAt))
      return false;

    const { generation, browserId, targetId, sequence } = frame;
    const sent = this.send({
      type: 'input',
      generation,
      browserId,
      targetId,
      sequence,
      lease: this.inputLease,
      scale: rect.width / 1280,
      offsetX: rect.left,
      offsetY: rect.top,
      input,
    });
    if (!sent) {
      this.clearPressed();
      this.inputLease = '';
      this.update({
        controller: false,
        error: 'Browser input was not sent. Reconnect without repeating uncertain actions.',
      });
      this.socket?.close();
    }
    return sent;
  };
}
