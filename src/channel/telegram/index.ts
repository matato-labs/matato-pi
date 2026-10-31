import { ChannelError } from '../types.js';
import type {
  ChannelProvider,
  Connection,
  ProviderDeliveryRequest,
  ProviderSink,
} from '../types.js';
import { TelegramHttp } from './http.js';
import type { TelegramFetch, TelegramResult } from './http.js';
import { TelegramPoller } from './poller.js';
import { sendTelegram } from './outbound.js';

export interface TelegramProviderOptions {
  fetch: TelegramFetch;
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
  constructor(private readonly options: TelegramProviderOptions) {
    this.http = new TelegramHttp(options.fetch);
  }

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
  send(request: ProviderDeliveryRequest): Promise<TelegramResult> {
    return sendTelegram(this.http, request);
  }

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

export function createTelegramProvider(options: TelegramProviderOptions): TelegramProvider {
  return new TelegramProvider(options);
}
export { normalizeTelegram, telegramMedia } from './events.js';
export { renderTelegram } from './render.js';
export type { TelegramFetch, TelegramResult } from './http.js';
