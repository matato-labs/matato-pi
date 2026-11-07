import { ChannelError } from '../types.ts';

import type { Connection } from '../connectionTypes.ts';

import type { NormalizedEvent } from '../eventTypes.ts';

import type { ProviderSink } from '../providerTypes.ts';

import { normalizeTelegram } from './events.ts';

import type { TelegramUpdate } from './events.ts';

import type { TelegramHttp } from './http.ts';

export interface TelegramPollerOptions {
  connection: Connection;
  token: string;
  sink: ProviderSink;
  http: TelegramHttp;
  /**
   * Reports a terminal polling failure.
   * @param code - Sanitized failure code.
   */
  onError?: (code: string) => void;
}

export class TelegramPoller {
  private readonly abort = new AbortController();
  private offset: number;

  /**
   * Restores the next update offset for one pinned connection.
   * @param options - Connection, credential, HTTP client and ingress callbacks.
   */
  constructor(private readonly options: TelegramPollerOptions) {
    const parsed = Number(options.connection.cursor ?? '0');

    this.offset = Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
  }

  /**
   * Polls updates until stopped or connection authority is revoked.
   * @returns Async callback that aborts requests and waits for the poll loop.
   */
  start(): () => Promise<void> {
    const running = this.run().catch(() => {
      if (!this.abort.signal.aborted) this.fail('poller_failure');
    });

    return async () => {
      this.abort.abort();
      await running;
    };
  }

  private fail(code: string): void {
    this.options.sink.failed?.(code);
    this.options.onError?.(code);
  }

  private async current(): Promise<boolean> {
    if (this.abort.signal.aborted) return false;

    return (await this.options.sink.current()) && !this.abort.signal.aborted;
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.abort.signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);

      this.abort.signal.addEventListener('abort', done, { once: true });
      if (this.abort.signal.aborted) done();
    });
  }

  private async acknowledge(update: TelegramUpdate, event: NormalizedEvent): Promise<void> {
    const { sink } = this.options;

    if (!update.callback_query || !(await this.current())) return;

    const answer = ['/help', '/status'].includes(event.text)
      ? 'Request accepted. See the conversation for details.'
      : 'Unsupported action.';

    await sink.answerInteraction?.(update.callback_query.id, event, answer);
  }

  private async receive(update: TelegramUpdate): Promise<void> {
    const event = normalizeTelegram(update);

    if (!event) return;

    try {
      const admitted = await this.options.sink.receive(event);

      if (admitted.state === 'pending') await this.acknowledge(update, event);
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'forbidden_or_stale') throw error;
    }
  }

  private async advance(updates: Array<TelegramUpdate>): Promise<void> {
    if (updates.length > 100) throw new ChannelError('invalid_provider_updates');

    for (const update of [...updates].sort((a, b) => a.update_id - b.update_id)) {
      if (!(await this.current())) return;
      if (!Number.isSafeInteger(update.update_id) || update.update_id < 0)
        throw new ChannelError('invalid_provider_update');
      if (update.update_id < this.offset) continue;
      await this.receive(update);
      if (!(await this.current())) return;

      const next = Math.max(this.offset, update.update_id + 1);

      await this.options.sink.updateCursor(String(next));
      this.offset = next;
    }
  }

  private async poll(): Promise<number> {
    const { token, http } = this.options;
    const response = await http.request<Array<TelegramUpdate>>(
      token,
      'getUpdates',
      {
        offset: this.offset,
        timeout: 10,
        limit: 100,
        allowed_updates: [
          'message',
          'edited_message',
          'channel_post',
          'edited_channel_post',
          'callback_query',
        ],
      },
      this.abort.signal,
    );

    if (response.state === 'ok') {
      await this.advance(response.value);

      return 1000;
    }
    if (response.state === 'rateLimited') return response.retryAfterMs;

    return 5000;
  }

  private async run(): Promise<void> {
    while (await this.current()) {
      let delay: number;

      try {
        delay = await this.poll();
      } catch {
        delay = 5000;
      }

      await this.pause(delay);
    }
  }
}
