import { lookup } from 'node:dns/promises';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { chromium, type ConnectOverCDPTransport } from 'playwright';
import WebSocket, { WebSocketServer } from 'ws';
import { BrowserLaunchFailure, BrowserStartupError } from '../domain/browser/index.ts';
import { prepareSandbox, type SandboxBrowser } from './sandboxBrowser.ts';

const limit = 16 * 1024 * 1024;

async function bounded<T>(result: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      result,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Browser companion did not acknowledge')),
          ms,
        ).unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function acknowledgement() {
  let resolve = () => {};
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

class Lease implements ConnectOverCDPTransport {
  onmessage?: (message: object) => void;
  onclose?: (reason?: string) => void;
  readonly ready = acknowledgement();
  readonly cleaned = acknowledgement();
  private ended = false;

  constructor(private readonly socket: WebSocket) {
    // A worker loss is not evidence that its process or profile is gone.
    socket.on('message', (data: Buffer, binary) => {
      if (!binary) {
        const value = data.toString();
        if (value === 'ready') this.ready.resolve();
        if (value === 'clean') this.cleaned.resolve();
        if (value === 'exited') this.endTransport();
        return;
      }
      try {
        this.onmessage?.(JSON.parse(data.toString()));
      } catch {
        socket.terminate();
      }
    });
    socket.once('close', () => this.endTransport());
    socket.send('start');
  }

  send(message: object): void {
    if (this.ended || this.socket.readyState !== WebSocket.OPEN)
      throw new Error('Browser connection ended');
    if (this.socket.bufferedAmount > limit) {
      this.socket.terminate();
      throw new Error('Browser connection overloaded');
    }
    this.socket.send(Buffer.from(JSON.stringify(message)));
  }

  close(): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send('stop');
  }

  private endTransport(): void {
    if (this.ended) return;
    this.ended = true;
    this.onclose?.('Browser companion disconnected');
  }

  async stop(): Promise<void> {
    this.close();
    await bounded(this.cleaned.promise, 8000);
    this.endTransport();
  }
}

/** Only the dedicated gateway may register clean workers. This port cannot request CDP. */
export class CompanionPool {
  private readonly listener = createServer((_request, reply) => reply.writeHead(404).end());
  private readonly upgrades = new WebSocketServer({
    noServer: true,
    maxPayload: limit,
    perMessageDeflate: false,
  });
  private readonly slots = new Map<string, WebSocket>();
  private readonly leased = new Map<string, Lease>();
  private readonly events = new EventEmitter();
  private closed = false;

  constructor() {
    this.listener.headersTimeout = 5000;
    this.listener.maxConnections = 32;
    this.listener.on('upgrade', (request, socket, head) => {
      const match = /^\/worker\/([a-f0-9]{12,64})$/.exec(request.url ?? '');
      if (!match || request.headers.origin) return socket.destroy();
      const worker = match[1]!;
      void this.fromGateway(request.socket.remoteAddress, socket)
        .then((trusted) => {
          if (!trusted || this.closed || this.slots.has(worker) || this.slots.size >= 2)
            return socket.destroy();
          this.upgrades.handleUpgrade(request, socket, head, (ws) => this.register(worker, ws));
        })
        .catch(() => socket.destroy());
    });
    // Bind before a Pi process can start. Do not recover from an occupied control port.
    this.listener.listen(47631);
  }

  private async fromGateway(peer: string | undefined, socket: Duplex): Promise<boolean> {
    const addresses = await lookup('browser-gateway', { family: 4, all: true });
    return (
      !socket.destroyed &&
      addresses.some(({ address }) => peer === address || peer === '::ffff:' + address)
    );
  }

  private register(id: string, socket: WebSocket): void {
    let alive = true;
    const heartbeat = setInterval(() => {
      if (!alive) return socket.terminate();
      alive = false;
      socket.ping();
    }, 5000).unref();
    socket.on('pong', () => {
      alive = true;
    });
    socket.on('error', () => socket.terminate());
    socket.once('close', () => {
      clearInterval(heartbeat);
      this.slots.delete(id);
      const old = this.leased.get(id);
      void old?.cleaned.promise.then(() => {
        if (this.leased.get(id) === old) this.leased.delete(id);
      });
    });
    this.leased.get(id)?.cleaned.resolve();
    this.leased.delete(id);
    this.slots.set(id, socket);
    this.events.emit('ready');
  }

  private available(): [string, WebSocket] | undefined {
    return [...this.slots].find(
      ([id, socket]) => !this.leased.has(id) && socket.readyState === WebSocket.OPEN,
    );
  }

  async launch(): Promise<SandboxBrowser> {
    if (!this.available() && !this.closed)
      await once(this.events, 'ready', { signal: AbortSignal.timeout(6000) }).catch(() => {});
    const next = this.available();
    if (!next || this.closed) throw new BrowserStartupError('connection');
    const [id, socket] = next;
    const lease = new Lease(socket);
    this.leased.set(id, lease);
    const close = () => lease.stop();
    let connected = false;
    try {
      await bounded(lease.ready.promise, 6000);
      const browser = await chromium.connectOverCDP(lease, { timeout: 8000 });
      const context = await bounded(
        browser.newContext({
          viewport: { width: 720, height: 1280 },
          deviceScaleFactor: 1,
          acceptDownloads: false,
        }),
        8000,
      );
      await bounded(context.newPage(), 8000);
      connected = true;
      await prepareSandbox({ context, close });
      return { context, close };
    } catch {
      try {
        await close();
      } catch {
        throw new BrowserLaunchFailure(close);
      }
      throw new BrowserStartupError(connected ? 'sandbox' : 'connection');
    }
  }

  close(): void {
    this.closed = true;
    this.events.emit('ready');
    for (const socket of this.slots.values()) socket.terminate();
    this.listener.closeAllConnections();
    this.listener.close();
    this.upgrades.close();
  }
}
