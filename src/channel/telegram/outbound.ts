import type { JsonObject } from '../jsonTypes.ts';

import type { ProviderDeliveryRequest } from '../providerTypes.ts';

import type { TelegramHttp, TelegramResult } from './http.ts';

interface MessagePayload {
  text?: string;
  emoji?: string;
  external_message_key?: string;
}

interface MessageReceipt {
  message_id: number;
}

async function sendText(
  http: TelegramHttp,
  request: ProviderDeliveryRequest,
): Promise<TelegramResult> {
  const payload = request.part.payload as MessagePayload;
  const text = payload.text ?? request.part.text;

  if (!text || text.length > 4096) return { state: 'rejected', error: 'message_too_long' };

  const data: JsonObject = { chat_id: request.delivery.destination.channel_key!, text };
  const thread = request.delivery.destination.thread_key;

  if (thread) data.message_thread_id = thread;

  const response = await http.request<MessageReceipt>(
    request.token,
    'sendMessage',
    data,
    request.signal,
  );

  if (response.state !== 'ok') return response;

  return Number.isSafeInteger(response.value.message_id) && response.value.message_id > 0
    ? { state: 'sent', messageKey: String(response.value.message_id) }
    : { state: 'uncertain', error: 'invalid_provider_receipt' };
}

async function reaction(
  http: TelegramHttp,
  request: ProviderDeliveryRequest,
): Promise<TelegramResult> {
  const payload = request.part.payload as MessagePayload;
  const id = payload.external_message_key ?? '';
  const emoji = payload.emoji ?? '';

  if (!/^[0-9]{1,20}$/.test(id) || !emoji || Buffer.byteLength(emoji) > 128)
    return { state: 'rejected', error: 'invalid_reaction' };

  const response = await http.request<boolean>(
    request.token,
    'setMessageReaction',
    {
      chat_id: request.delivery.destination.channel_key!,
      message_id: id,
      reaction: [{ type: 'emoji', emoji }],
    },
    request.signal,
  );

  if (response.state !== 'ok') return response;

  return response.value === true
    ? { state: 'sent', messageKey: id }
    : { state: 'uncertain', error: 'invalid_provider_receipt' };
}

/**
 * Validates a Telegram destination and performs one send or reaction request.
 * @param http - Bounded Bot API client.
 * @param request - Pinned delivery part, credential and cancellation signal.
 * @returns Verified receipt, rate limit, rejection or sanitized uncertainty.
 */
export function sendTelegram(
  http: TelegramHttp,
  request: ProviderDeliveryRequest,
): Promise<TelegramResult> {
  const chat = (request.delivery.destination.channel_key as string) ?? '';
  const thread = (request.delivery.destination.thread_key as string) ?? '';

  if (!/^-?[0-9]{1,20}$/.test(chat) || (thread && !/^[0-9]{1,20}$/.test(thread)))
    return Promise.resolve({ state: 'rejected', error: 'invalid_destination' });
  if (request.delivery.operation === 'send') return sendText(http, request);
  if (request.delivery.operation === 'reaction_set') return reaction(http, request);

  return Promise.resolve({ state: 'rejected', error: 'unsupported_operation' });
}
