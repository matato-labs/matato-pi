import type { JsonObject } from '../jsonTypes.ts';

import type { ProviderResult } from '../providerTypes.ts';

/**
 * Executes an injected Telegram HTTP request.
 * @param url - Bot API URL containing a transient credential; never log it.
 * @param options - HTTP method, JSON body, redirect policy and abort signal.
 * @returns Fetch response stream.
 * @throws {Error} If transport or cancellation fails.
 */
export type TelegramFetch = (url: string, options: RequestInit) => Promise<Response>;

export type TelegramResult = ProviderResult;

type Failure = Exclude<TelegramResult, { state: 'sent' }>;

export type TelegramResponse<T> = { state: 'ok'; value: T } | Failure;

interface Envelope<T> {
  ok: boolean;
  result: T;
  parameters?: { retry_after?: number };
}

async function readBody<T>(response: Response): Promise<Envelope<T>> {
  const reader = response.body?.getReader();

  if (!reader) throw new Error('provider_response');

  const chunks: Array<Uint8Array> = [];
  let size = 0;

  try {
    for (;;) {
      const chunk = await reader.read();

      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 2_000_000) throw new Error('provider_response_too_large');
      chunks.push(chunk.value);
    }

    return JSON.parse(Buffer.concat(chunks, size).toString('utf8')) as Envelope<T>;
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}

function rateLimit(seconds = 0): Failure {
  return Number.isInteger(seconds) && seconds > 0 && seconds <= 2_147_483
    ? { state: 'rateLimited', retryAfterMs: seconds * 1000 }
    : { state: 'uncertain', error: 'invalid_retry_after' };
}

function statusFailure(status: number): Failure | null {
  if (status === 408) return { state: 'uncertain', error: 'provider_timeout' };
  if (status >= 400 && status < 500 && status !== 429)
    return { state: 'rejected', error: `http_status:${status}` };
  if (status >= 500) return { state: 'uncertain', error: 'provider_response' };

  return null;
}

export class TelegramHttp {
  /**
   * Uses an injected transport for bounded Telegram API calls.
   * @param fetch - Fetch implementation that honors request options.
   */
  constructor(private readonly fetch: TelegramFetch) {}

  /**
   * Sends one JSON Bot API request without redirects or internal retries.
   * @param token - Bot credential, used only in the transient request URL.
   * @param method - Bot API method name.
   * @param payload - JSON method arguments.
   * @param signal - Optional caller cancellation signal.
   * @returns Typed success value or sanitized rate limit, rejection or uncertainty.
   */
  async request<T>(
    token: string,
    method: string,
    payload: JsonObject,
    signal?: AbortSignal,
  ): Promise<TelegramResponse<T>> {
    try {
      signal?.throwIfAborted();

      const deadline = AbortSignal.timeout(15_000);
      const response = await this.fetch(
        `https://api.telegram.org/bot${encodeURIComponent(token)}/${method}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          redirect: 'error',
          signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
        },
      );
      const failure = statusFailure(response.status);

      if (failure) {
        await response.body?.cancel();

        return failure;
      }

      const body = await readBody<T>(response);

      if (response.status === 429) return rateLimit(body?.parameters?.retry_after);
      if (response.ok && body?.ok === true && body.result != null)
        return { state: 'ok', value: body.result };

      return { state: 'uncertain', error: 'provider_response' };
    } catch {
      return { state: 'uncertain', error: 'transport_failure' };
    }
  }
}
