import type { JsonObject, ProviderResult } from '../types.js';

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
  constructor(private readonly fetch: DiscordFetch) {}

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

export function discordFailure(
  response: DiscordHttpResponse,
): Exclude<DiscordResult, { state: 'sent' }> {
  const delay = response.body?.retry_after ?? -1;
  if (response.status === 429 && Number.isFinite(delay) && delay >= 0) {
    return { state: 'rateLimited', retryAfterMs: Math.ceil(delay * 1000) };
  }
  return statusFailure(response.status);
}

export function snowflake(value: string): boolean {
  return /^[0-9]{1,20}$/.test(value);
}
