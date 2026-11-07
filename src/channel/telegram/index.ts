import { ChannelError } from '../types.ts';

import type { ChannelProvider, ProviderDeliveryRequest, ProviderSink } from '../providerTypes.ts';

import type { Connection } from '../connectionTypes.ts';

import { TelegramHttp } from './http.ts';

import type { TelegramFetch, TelegramResult } from './http.ts';

import { TelegramPoller } from './poller.ts';

import { sendTelegram } from './outbound.ts';

export interface TelegramProviderOptions {
  fetch: TelegramFetch;
  /**
   * Reports a sanitized terminal polling failure.
   * @param code - Safe failure code without provider credentials.
   */
  onError?: (code: string) => void;
}

export interface TelegramRemoteFile {
  file_id: string;
  file_path: string;
  file_size?: number;
}

interface TelegramBot {
  id: number;
  is_bot: boolean;
  username?: string;
  first_name?: string;
}

function safeFilePath(path: string): boolean {
  if (!path || path.length > 1024 || !/^[a-zA-Z0-9_./-]+$/.test(path)) return false;

  return path.split('/').every((segment) => !['', '.', '..'].includes(segment));
}

function validFile(file: TelegramRemoteFile, id: string): boolean {
  const size = file.file_size ?? 0;

  return (
    file.file_id === id &&
    safeFilePath(file.file_path) &&
    Number.isSafeInteger(size) &&
    size >= 0 &&
    size <= 10_000_000
  );
}

export class TelegramProvider implements ChannelProvider {
  private readonly http: TelegramHttp;

  /**
   * Creates a Telegram adapter with an injected HTTP transport.
   * @param options - Fetch implementation and optional sanitized error callback.
   */
  constructor(private readonly options: TelegramProviderOptions) {
    this.http = new TelegramHttp(options.fetch);
  }

  /**
   * Verifies that a token identifies a Telegram bot.
   * @param token - Bot credential to verify.
   * @returns Verified bot ID and display name.
   * @throws {ChannelError} If identity verification fails.
   */
  async verify(token: string): Promise<{ id: string; name: string }> {
    const response = await this.http.request<TelegramBot>(token, 'getMe', {});

    if (
      response.state === 'ok' &&
      response.value.is_bot === true &&
      Number.isSafeInteger(response.value.id) &&
      response.value.id > 0
    ) {
      return {
        id: String(response.value.id),
        name: response.value.username ?? response.value.first_name ?? String(response.value.id),
      };
    }
    throw new ChannelError('identity_verification_failed');
  }

  /**
   * Performs one Telegram send or lifecycle reaction.
   * @param request - Pinned delivery part, credential and abort signal.
   * @returns Receipt, rate limit, rejection or uncertain outcome.
   */
  send(request: ProviderDeliveryRequest): Promise<TelegramResult> {
    return sendTelegram(this.http, request);
  }

  /**
   * Attempts one Telegram callback query acknowledgment.
   * @param _connection - Owning connection snapshot; unused by the Bot API call.
   * @param token - Bot credential.
   * @param interactionToken - Transient callback query ID.
   * @param answer - Plain acknowledgment text.
   * @returns Confirmed, rejected or uncertain acknowledgment state.
   */
  async answerInteraction(
    _connection: Connection,
    token: string,
    interactionToken: string,
    answer: string,
  ): Promise<'answered' | 'rejected' | 'uncertain'> {
    const response = await this.http.request<boolean>(token, 'answerCallbackQuery', {
      callback_query_id: interactionToken,
      text: answer,
    });

    if (response.state === 'ok') return response.value === true ? 'answered' : 'uncertain';

    return response.state === 'rejected' ? 'rejected' : 'uncertain';
  }

  /**
   * Fetches and validates Telegram metadata for a bounded remote file.
   * @param token - Bot credential.
   * @param fileId - Provider file identity, limited to 512 UTF-8 bytes.
   * @param signal - Cancellation signal for the lookup.
   * @returns Validated provider file identity, path and optional size.
   * @throws {ChannelError} If the identity, response, path or size is invalid or lookup fails.
   */
  async getFile(token: string, fileId: string, signal: AbortSignal): Promise<TelegramRemoteFile> {
    if (!fileId || Buffer.byteLength(fileId) > 512) throw new ChannelError('invalid_provider_file');

    const response = await this.http.request<TelegramRemoteFile>(
      token,
      'getFile',
      { file_id: fileId },
      signal,
    );

    if (response.state !== 'ok')
      throw new ChannelError(response.state === 'rateLimited' ? 'rate_limited' : response.error);
    if (!validFile(response.value, fileId)) throw new ChannelError('invalid_provider_file');

    return response.value;
  }

  /**
   * Starts polling updates for one verified connection generation.
   * @param connection - Enabled connection snapshot and stored cursor.
   * @param token - Credential pinned to the snapshot.
   * @param sink - Ingress and lifecycle callbacks.
   * @returns Async callback that aborts polling and waits for shutdown.
   * @throws {ChannelError} If the connection is disabled.
   */
  async start(
    connection: Connection,
    token: string,
    sink: ProviderSink,
  ): Promise<() => Promise<void>> {
    if (!connection.enabled) throw new ChannelError('connection_disabled');

    return new TelegramPoller({
      connection,
      token,
      sink,
      http: this.http,
      onError: this.options.onError,
    }).start();
  }
}

/**
 * Creates the Telegram channel adapter with injected HTTP I/O.
 * @param options - Fetch implementation and optional error callback.
 * @returns Configured Telegram provider.
 */
export function createTelegramProvider(options: TelegramProviderOptions): TelegramProvider {
  return new TelegramProvider(options);
}

export { normalizeTelegram, telegramMedia } from './events.ts';
export { renderTelegram } from './render.ts';
export type { TelegramFetch, TelegramResult } from './http.ts';
