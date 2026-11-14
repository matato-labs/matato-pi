import type { NormalizedEvent } from '../eventTypes.ts';

export interface TelegramMessage {
  message_id?: number;
  from?: { id: number; is_bot?: boolean };
  sender_chat?: { id: number };
  chat?: { id: number; type?: 'private' | 'group' | 'supergroup' | 'channel' };
  text?: string;
  caption?: string;
  message_thread_id?: number;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
  channel_post?: TelegramMessage;
  edited_channel_post?: TelegramMessage;
  callback_query?: { id: string; from: { id: number }; message?: TelegramMessage; data?: string };
}

function updateMessage(
  update: TelegramUpdate,
): { message: TelegramMessage; kind: NormalizedEvent['kind'] } | null {
  if (update.message) return { message: update.message, kind: 'message' };
  if (update.edited_message) return { message: update.edited_message, kind: 'edit' };

  const channel = update.channel_post ?? update.edited_channel_post;

  if (channel)
    return {
      message: channel,
      kind: update.edited_channel_post ? 'edit' : 'message',
    };

  const query = update.callback_query;

  if (!query?.message) return null;

  return {
    message: { ...query.message, sender_chat: undefined, from: query.from, text: query.data ?? '' },
    kind: 'interaction',
  };
}

function actorType(message: TelegramMessage): NormalizedEvent['actor_type'] {
  return message.sender_chat ? 'chat' : message.from?.is_bot ? 'bot' : 'user';
}

/**
 * Converts a supported Telegram update into a durable channel event payload.
 * @param update - Raw Bot API update.
 * @returns Normalized message, edit or interaction, or null for unsupported or invalid identity.
 */
export function normalizeTelegram(update: TelegramUpdate): NormalizedEvent | null {
  if (!Number.isSafeInteger(update.update_id) || update.update_id < 0) return null;

  const normalized = updateMessage(update);

  if (!normalized) return null;

  const { message, kind } = normalized;
  const actor = message.sender_chat?.id ?? message.from?.id;
  const chat = message.chat?.id;
  const id = message.message_id;

  if (![actor, chat, id].every(Number.isSafeInteger)) return null;

  return {
    event_key: `telegram:${update.update_id}`,
    kind,
    channel_key: String(chat),
    guild_key: '',
    thread_key: String(message.message_thread_id ?? ''),
    actor_key: String(actor),
    actor_type: actorType(message),
    audience:
      message.chat?.type === 'private' ? 'private' : message.chat?.type ? 'shared' : 'unknown',
    external_message_key: String(id),
    text: message.text ?? message.caption ?? '',
    cursor: String(update.update_id + 1),
  };
}
