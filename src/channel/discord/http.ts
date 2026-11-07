import type { JsonObject } from '../jsonTypes.ts';

import type { ProviderResult } from '../providerTypes.ts';

/**
 * Executes an injected Discord HTTP request.
 * @param url - Discord API URL; treat routes and credentials as sensitive.
 * @param options - HTTP method, headers, body, redirect policy and abort signal.
 * @returns Fetch response stream.
 * @throws {Error} If transport or cancellation fails.
 */
export type DiscordFetch = (url: string, options: RequestInit) => Promise<Response>;

export type DiscordResult = ProviderResult;

export interface DiscordResponse {
  id?: string;
  username?: string;
  bot?: boolean;
  type?: number;
  parent_id?: string;
  guild_id?: string;
  retry_after?: number;
}

export interface DiscordHttpResponse {
  status: number;
  body: DiscordResponse | null;
}

export interface DiscordRequestOptions {
  body?: JsonObject | FormData;
  signal?: AbortSignal;
  timeout?: number;
}

async function readBody(response: Response): Promise<DiscordResponse | null> {
  const reader = response.body?.getReader();

  if (!reader) return null;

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

    const bytes = Buffer.concat(chunks, size);

    try {
      return JSON.parse(bytes.toString('utf8')) as DiscordResponse;
    } catch {
      return null;
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}

function requestOptions(
  token: string | null,
  method: string,
  options: DiscordRequestOptions,
): RequestInit {
  const headers: Record<string, string> = {};

  if (token !== null) headers.authorization = `Bot ${token}`;

  const { body, signal } = options;
  const deadline = AbortSignal.timeout(options.timeout ?? 15_000);

  if (body && !(body instanceof FormData)) headers['content-type'] = 'application/json';

  return {
    method,
    headers,
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    ...(body ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}),
  };
}

export class DiscordHttp {
  /**
   * Uses an injected transport for bounded Discord API requests.
   * @param fetch - Fetch implementation that honors request options.
   */
  constructor(private readonly fetch: DiscordFetch) {}

  /**
   * Sends one Discord API request with a bounded response and no redirects.
   * @param token - Bot credential, or null for unauthenticated interaction callbacks.
   * @param method - HTTP method.
   * @param route - API v10 path beginning with a slash.
   * @param options - Optional body, abort signal and timeout in milliseconds.
   * @returns Status and parsed response body, or null when omitted or invalid JSON.
   * @throws {Error} If transport, cancellation or response-size validation fails.
   */
  async request(
    token: string | null,
    method: string,
    route: string,
    options: DiscordRequestOptions = {},
  ): Promise<DiscordHttpResponse> {
    options.signal?.throwIfAborted();

    const response = await this.fetch(
      `https://discord.com/api/v10${route}`,
      requestOptions(token, method, options),
    );

    if (response.status === 204 || (response.status >= 400 && response.status !== 429)) {
      await response.body?.cancel();

      return { status: response.status, body: null };
    }

    return { status: response.status, body: await readBody(response) };
  }
}

function statusFailure(status: number): Exclude<DiscordResult, { state: 'sent' }> {
  if (status === 401) return { state: 'rejected', error: 'invalid_bot_token' };
  if (status === 403) return { state: 'rejected', error: 'missing_access_or_permissions' };

  const rejected = status >= 400 && status < 500 && ![408, 429].includes(status);

  return { state: rejected ? 'rejected' : 'uncertain', error: `http_status:${status}` };
}

/**
 * Converts a failed Discord response into a safe delivery outcome.
 * @param response - HTTP status and bounded parsed body.
 * @returns Rate limit, rejection or uncertain outcome without provider body text.
 */
export function discordFailure(
  response: DiscordHttpResponse,
): Exclude<DiscordResult, { state: 'sent' }> {
  const delay = response.body?.retry_after ?? -1;

  if (response.status === 429 && Number.isFinite(delay) && delay >= 0) {
    return { state: 'rateLimited', retryAfterMs: Math.ceil(delay * 1000) };
  }

  return statusFailure(response.status);
}

/**
 * Checks the decimal shape accepted for Discord identities.
 * @param value - Provider identity to validate.
 * @returns Whether it contains one to twenty decimal digits.
 */
export function snowflake(value: string): boolean {
  return /^[0-9]{1,20}$/.test(value);
}
