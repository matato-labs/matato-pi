import type { Connection } from '../connectionTypes.ts';

import type { JsonObject } from '../jsonTypes.ts';

import type { NormalizedEvent } from '../eventTypes.ts';

import type { ProviderSink } from '../providerTypes.ts';

import { normalizeDiscord } from './events.ts';

import type { DiscordInteraction, DiscordMessage, DiscordReaction } from './events.ts';

import type { DiscordInteractions } from './interactions.ts';

export const discordIntents = 1 | 512 | 1024 | 4096 | 8192 | 32768;

export interface DiscordSocket {
  /**
   * Sends a serialized gateway frame.
   * @param data - JSON frame text.
   * @throws {Error} If the socket cannot send.
   */
  send(data: string): void;

  /**
   * Closes the transport.
   * @param code - Optional WebSocket close code.
   * @param reason - Optional close reason.
   */
  close(code?: number, reason?: string): void;

  /**
   * Subscribes to received frames.
   * @param type - Message event name.
   * @param listener - Callback receiving frame text.
   */
  addEventListener(type: 'message', listener: (event: MessageEvent<string>) => void): void;

  /**
   * Subscribes to transport closure.
   * @param type - Close event name.
   * @param listener - Callback receiving the close code and reason.
   */
  addEventListener(type: 'close', listener: (event: CloseEvent) => void): void;

  /**
   * Subscribes to transport errors.
   * @param type - Error event name.
   * @param listener - Callback receiving the error event.
   */
  addEventListener(type: 'error', listener: (event: Event) => void): void;

  /**
   * Removes a frame subscription.
   * @param type - Message event name.
   * @param listener - Previously registered frame callback.
   */
  removeEventListener(type: 'message', listener: (event: MessageEvent<string>) => void): void;

  /**
   * Removes a close subscription.
   * @param type - Close event name.
   * @param listener - Previously registered close callback.
   */
  removeEventListener(type: 'close', listener: (event: CloseEvent) => void): void;

  /**
   * Removes an error subscription.
   * @param type - Error event name.
   * @param listener - Previously registered error callback.
   */
  removeEventListener(type: 'error', listener: (event: Event) => void): void;
}

export interface ResumeState {
  sessionId: string;
  sequence: number;
  resumeUrl: string;
}

interface Ready {
  session_id: string;
  resume_gateway_url: string;
}

interface Dispatch {
  op: 0;
  s: number;
  t: string;
  d: DiscordMessage | DiscordInteraction | DiscordReaction | Ready;
}

type GatewayFrame =
  | Dispatch
  | { op: 10; d: { heartbeat_interval: number } }
  | { op: 9; d: boolean }
  | { op: 1 | 7 | 11; d: null };

export interface SocketOutcome {
  fatal?: string;
  delay?: number;
  stable: boolean;
  resume: ResumeState | null;
}

export interface GatewaySessionOptions {
  connection: Connection;
  token: string;
  sink: ProviderSink;
  interactions: DiscordInteractions;
  signal: AbortSignal;
  resume: ResumeState | null;
  /**
   * Supplies the session clock.
   * @returns Current Unix time in milliseconds.
   */
  now: () => number;

  /**
   * Supplies initial heartbeat jitter.
   * @returns Fraction from zero inclusive to one exclusive.
   */
  random: () => number;

  /**
   * Opens a session transport.
   * @param url - Validated Discord gateway URL.
   * @returns Gateway socket.
   */
  socket: (url: string) => DiscordSocket;
}

/**
 * Validates a secure Discord gateway origin and sets the protocol version.
 * @param value - Gateway URL, defaulting to the public Discord gateway.
 * @returns URL with API v10 JSON encoding parameters.
 * @throws {Error} If the URL has an unsafe scheme, host, credentials or port.
 */
export function gatewayUrl(value = 'wss://gateway.discord.gg'): string {
  const url = new URL(value);

  if (
    url.protocol !== 'wss:' ||
    url.username ||
    url.password ||
    url.port ||
    (url.hostname !== 'gateway.discord.gg' && !url.hostname.endsWith('.discord.gg'))
  )
    throw new Error('invalid_gateway_url');
  url.search = '?v=10&encoding=json';

  return url.toString();
}

function dispatchEvent(frame: Dispatch, session: string): NormalizedEvent | null {
  const sequence = `${session}:${frame.s}`;

  if (frame.t === 'MESSAGE_CREATE' || frame.t === 'MESSAGE_UPDATE')
    return normalizeDiscord({ name: frame.t, data: frame.d as DiscordMessage }, sequence);
  if (frame.t === 'MESSAGE_REACTION_ADD' || frame.t === 'MESSAGE_REACTION_REMOVE')
    return normalizeDiscord({ name: frame.t, data: frame.d as DiscordReaction }, sequence);

  return null;
}

export class GatewaySession {
  private socket?: DiscordSocket;
  private readonly abort = new AbortController();
  private readonly signal: AbortSignal;
  private readonly opened: number;
  private resume: ResumeState | null;
  private authenticated = false;
  private hello = false;
  private heartbeatPending = false;
  private heartbeat?: ReturnType<typeof setTimeout>;
  private handshake?: ReturnType<typeof setTimeout>;
  private interval = 0;
  private ended = false;
  private queued = 0;
  private tail = Promise.resolve();
  private readonly interactions = new Set<Promise<boolean>>();
  private receivedSequence: number | null;
  private complete!: (outcome: SocketOutcome) => void;

  /**
   * Creates one gateway session with pinned connection authority.
   * @param options - Transport, resume state, callbacks, clock and cancellation.
   */
  constructor(private readonly options: GatewaySessionOptions) {
    this.resume = options.resume;
    this.receivedSequence = options.resume?.sequence ?? null;
    this.opened = options.now();
    this.signal = AbortSignal.any([options.signal, this.abort.signal]);
  }

  /**
   * Opens the socket, handles protocol frames and waits for admitted callbacks.
   * @returns Resume state and reconnect guidance after the session closes.
   */
  run(): Promise<SocketOutcome> {
    return new Promise((resolve) => {
      this.complete = resolve;

      try {
        this.socket = this.options.socket(gatewayUrl(this.resume?.resumeUrl));
      } catch {
        this.finish();

        return;
      }

      this.handshake = setTimeout(() => this.finish(), 15_000);
      this.socket.addEventListener('message', this.message);
      this.socket.addEventListener('close', this.closed);
      this.socket.addEventListener('error', this.errored);
      this.options.signal.addEventListener('abort', this.stopped, { once: true });
      if (this.options.signal.aborted) this.finish();
    });
  }

  private finish(extra: { fatal?: string; delay?: number } = {}): void {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.handshake);
    clearTimeout(this.heartbeat);
    this.abort.abort();
    this.options.signal.removeEventListener('abort', this.stopped);
    this.socket?.removeEventListener('message', this.message);
    this.socket?.removeEventListener('close', this.closed);
    this.socket?.removeEventListener('error', this.errored);

    // 1000/1001 invalidate Discord's resume session even on a healthy transport.
    try {
      this.socket?.close(4000, 'reconnect');
    } catch {
      /* Socket may already be closed. */
    }

    // Closing a socket does not finish callbacks already admitted to the sink or concurrent ACKs.
    void Promise.allSettled([this.tail, ...this.interactions]).then(() => {
      this.complete({
        stable: this.authenticated && this.options.now() - this.opened >= 60_000,
        resume: this.resume,
        ...extra,
      });
    });
  }

  private send(payload: JsonObject): void {
    if (this.ended) return;

    try {
      this.socket?.send(JSON.stringify(payload));
    } catch {
      this.finish();
    }
  }

  private beat = (): void => {
    this.heartbeatPending = true;
    this.send({ op: 1, d: this.receivedSequence });
  };
  private heartbeatTick = (): void => {
    if (this.heartbeatPending) {
      this.finish();

      return;
    }
    this.beat();
    if (!this.ended) this.heartbeat = setTimeout(this.heartbeatTick, this.interval);
  };

  private identify(interval: number): void {
    if (this.hello || !Number.isFinite(interval) || interval < 1 || interval > 300_000)
      throw new Error('invalid_gateway_hello');
    this.hello = true;
    this.interval = interval;
    this.heartbeat = setTimeout(this.heartbeatTick, Math.floor(this.options.random() * interval));

    const { token } = this.options;

    this.send(
      this.resume
        ? { op: 6, d: { token, session_id: this.resume.sessionId, seq: this.resume.sequence } }
        : {
            op: 2,
            d: {
              token,
              intents: discordIntents,
              properties: { os: 'linux', browser: 'matatoPi', device: 'matatoPi' },
            },
          },
    );
  }

  private async commit(sequence: number): Promise<void> {
    if (this.ended || !this.resume) return;

    const next = { ...this.resume, sequence };

    await this.options.sink.updateCursor(JSON.stringify(next));
    if (!this.ended) this.resume = next;
  }

  private ready(frame: Dispatch): void {
    if (frame.t === 'READY') {
      const ready = frame.d as Ready;

      if (!ready.session_id) throw new Error('invalid_gateway_session');
      this.resume = {
        sessionId: ready.session_id,
        resumeUrl: gatewayUrl(ready.resume_gateway_url),
        sequence: frame.s,
      };
    }
    this.authenticated = true;
    clearTimeout(this.handshake);
  }

  private async receive(event: NormalizedEvent): Promise<void> {
    const { connection, sink } = this.options;

    if (
      !connection.allowed_sender_ids.includes(event.actor_key) ||
      event.actor_key === connection.bot_id
    )
      return;

    try {
      await sink.receive(event);
    } catch (error) {
      const ignored = [
        'forbidden_or_stale',
        'mention_required',
        'unsupported_channel_type',
        'invalid_provider_channel',
      ];

      if (!(error instanceof Error) || !ignored.includes(error.message)) throw error;
    }
  }

  private async dispatch(frame: Dispatch): Promise<void> {
    if (this.ended) return;
    if (!(await this.options.sink.current())) {
      this.finish({ fatal: 'forbidden_or_stale' });

      return;
    }
    if (this.ended) return;
    if (frame.t === 'READY' || frame.t === 'RESUMED') this.ready(frame);
    else {
      const event = dispatchEvent(frame, this.resume?.sessionId ?? '');

      if (event) {
        event.cursor = JSON.stringify({ ...this.resume, sequence: frame.s });
        await this.receive(event);
      }
    }
    await this.commit(frame.s);
  }

  private enqueue(operation: () => Promise<void>): void {
    if (++this.queued > 256) {
      this.finish();

      return;
    }
    this.tail = this.tail
      .then(async () => {
        if (!this.ended) await operation();
      })
      .catch(() => this.finish())
      .finally(() => {
        this.queued--;
      });
  }

  private enqueueInteraction(payload: DiscordInteraction, sequence: number): void {
    if (this.queued >= 256) {
      this.finish();

      return;
    }

    const { connection, sink, interactions } = this.options;
    // ACKs begin immediately, not behind durable message admissions; queued state has no token.
    const acknowledged = interactions.handle(connection, payload, sink, this.signal).then(
      () => true,
      () => false,
    );

    this.interactions.add(acknowledged);
    void acknowledged.then(() => this.interactions.delete(acknowledged));
    this.enqueue(async () => {
      if (!(await acknowledged)) throw new Error('interaction_admission_failed');
      await this.commit(sequence);
    });
  }

  private frame(frame: GatewayFrame): void {
    switch (frame.op) {
      case 10:
        this.identify(frame.d.heartbeat_interval);
        return;
      case 11:
        this.heartbeatPending = false;
        return;
      case 1:
        this.beat();
        return;
      case 7:
        this.finish();
        return;
      case 9:
        this.invalidSession(frame.d);
        return;
      case 0:
        this.queueDispatch(frame);
        return;
    }
  }

  private invalidSession(resumable: boolean): void {
    if (!resumable) this.resume = null;
    this.finish({ delay: 1000 + Math.floor(this.options.random() * 4000) });
  }

  private queueDispatch(frame: Dispatch): void {
    if (!Number.isSafeInteger(frame.s) || frame.s < 0) return;
    this.receivedSequence = frame.s;
    if (frame.t === 'INTERACTION_CREATE')
      this.enqueueInteraction(frame.d as DiscordInteraction, frame.s);
    else this.enqueue(() => this.dispatch(frame));
  }

  private message = (input: MessageEvent<string>): void => {
    if (this.ended) return;

    try {
      if (input.data.length > 2_000_000) throw new Error('gateway_frame_too_large');
      this.frame(JSON.parse(input.data) as GatewayFrame);
    } catch {
      this.finish();
    }
  };
  private closed = (event: CloseEvent): void => {
    if ([4007, 4009].includes(event.code)) this.resume = null;
    if ([4004, 4010, 4011, 4012, 4013, 4014].includes(event.code))
      this.finish({ fatal: `gateway_close:${event.code}` });
    else this.finish();
  };
  private errored = (): void => this.finish();
  private stopped = (): void => this.finish();
}
