import type { Connection } from '../connectionTypes.ts';

import type { ProviderSink } from '../providerTypes.ts';

import type { DiscordInteractions } from './interactions.ts';

import { GatewaySession, gatewayUrl } from './gatewaySocket.ts';

import type { DiscordSocket, ResumeState } from './gatewaySocket.ts';

export { discordIntents } from './gatewaySocket.ts';
export type { DiscordSocket } from './gatewaySocket.ts';

export interface DiscordGatewayOptions {
  /**
   * Opens a gateway WebSocket.
   * @param url - Validated secure Discord gateway URL.
   * @returns Socket transport.
   */
  socket: (url: string) => DiscordSocket;

  /**
   * Supplies reconnect and heartbeat jitter.
   * @returns Random fraction from zero inclusive to one exclusive.
   */
  random?: () => number;

  /**
   * Supplies the gateway clock.
   * @returns Current Unix time in milliseconds.
   */
  now?: () => number;

  /**
   * Reports terminal gateway failures without raw provider data.
   * @param code - Sanitized failure code.
   */
  onError?: (code: string) => void;
}

function resumeState(cursor: string | null): ResumeState | null {
  if (!cursor) return null;

  try {
    const value = JSON.parse(cursor) as ResumeState;

    if (!value.sessionId || !Number.isSafeInteger(value.sequence) || value.sequence < 0)
      return null;
    gatewayUrl(value.resumeUrl);

    return value;
  } catch {
    return null;
  }
}

function pause(delay: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, delay);

    signal.addEventListener('abort', done, { once: true });
    if (signal.aborted) done();
  });
}

export class DiscordGateway {
  /**
   * Creates a bounded reconnect loop with immediate interaction acknowledgment.
   * @param options - Socket factory, jitter, clock and diagnostics.
   * @param interactions - Interaction acknowledgment owner.
   */
  constructor(
    private readonly options: DiscordGatewayOptions,
    private readonly interactions: DiscordInteractions,
  ) {}

  /**
   * Runs the gateway until aborted, revoked or reconnect capacity is exhausted.
   * @param connection - Verified connection snapshot and optional resume cursor.
   * @param token - Bot credential pinned to the connection.
   * @param sink - Durable ingress and lifecycle callbacks.
   * @returns Async stop callback that waits for admitted work to finish.
   */
  async start(
    connection: Connection,
    token: string,
    sink: ProviderSink,
  ): Promise<() => Promise<void>> {
    const abort = new AbortController();
    const running = this.run({ connection, token, sink, signal: abort.signal }).catch(() => {
      if (!abort.signal.aborted) this.fail(sink, 'gateway_failure');
    });

    return async () => {
      abort.abort();
      await running;
    };
  }

  private fail(sink: ProviderSink, code: string): void {
    sink.failed?.(code);
    this.options.onError?.(code);
  }

  private async run(input: {
    connection: Connection;
    token: string;
    sink: ProviderSink;
    signal: AbortSignal;
  }): Promise<void> {
    const random = this.options.random ?? Math.random;
    let resume = resumeState(input.connection.cursor);
    let failures = 0;

    while (!input.signal.aborted && (await input.sink.current())) {
      if (input.signal.aborted) return;

      const result = await new GatewaySession({
        ...input,
        resume,
        random,
        now: this.options.now ?? Date.now,
        socket: this.options.socket,
        interactions: this.interactions,
      }).run();

      resume = result.resume;
      if (input.signal.aborted) return;
      if (result.fatal) {
        this.fail(input.sink, result.fatal);

        return;
      }
      failures = result.stable ? 0 : failures + 1;
      if (failures >= 8) {
        this.fail(input.sink, 'gateway_reconnect_exhausted');

        return;
      }
      await pause(
        result.delay ?? Math.min(60_000, 1000 * 2 ** failures) + Math.floor(random() * 1000),
        input.signal,
      );
    }
  }
}
