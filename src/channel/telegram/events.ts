import type { JsonObject } from '../jsonTypes.ts';

import type { NormalizedEvent } from '../eventTypes.ts';

export interface TelegramFile {
  file_id: string;
  mime_type?: string;
  file_name?: string;
  width?: number;
  height?: number;
}

export interface TelegramMessage {
  message_id?: number;
  from?: { id: number; is_bot?: boolean };
  sender_chat?: { id: number };
  chat?: { id: number; type?: 'private' | 'group' | 'supergroup' | 'channel' };
  text?: string;
  caption?: string;
  message_thread_id?: number;
  media_group_id?: string;
  photo?: Array<TelegramFile>;
  animation?: TelegramFile;
  sticker?: TelegramFile;
  video?: TelegramFile;
  video_note?: TelegramFile;
  document?: TelegramFile;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
  channel_post?: TelegramMessage;
  edited_channel_post?: TelegramMessage;
  callback_query?: { id: string; from: { id: number }; message?: TelegramMessage; data?: string };
}

interface MediaItem {
  kind: string;
  file: TelegramFile;
}

function mediaItems(message: TelegramMessage): Array<MediaItem> {
  const photos = message.photo ?? [];
  const largest = photos.reduce<TelegramFile | undefined>(
    (selected, file) =>
      !selected ||
      (file.width ?? 0) * (file.height ?? 0) > (selected.width ?? 0) * (selected.height ?? 0)
        ? file
        : selected,
    undefined,
  );
  const items: Array<MediaItem> = largest ? [{ kind: 'photo', file: largest }] : [];

  for (const kind of ['animation', 'sticker', 'video', 'video_note', 'document'] as const) {
    const file = message[kind];

    if (file) items.push({ kind, file });
  }

  return items;
}

function attachment(message: TelegramMessage, item: MediaItem): JsonObject {
  return {
    file_id: item.file.file_id,
    kind: item.kind,
    content_type: item.file.mime_type ?? null,
    filename: item.file.file_name ?? null,
    channel_id: String(message.chat?.id ?? ''),
    message_id: String(message.message_id ?? ''),
  };
}

/**
 * Extracts up to four unique bounded attachment identities from a message.
 * @param message - Telegram message with optional media and album identity.
 * @returns Persistable attachment metadata without credentials or remote file paths.
 */
export function telegramMedia(message: TelegramMessage): JsonObject {
  const seen = new Set<string>();
  const attachments: Array<JsonObject> = [];

  for (const item of mediaItems(message)) {
    const id = item.file.file_id;

    if (!id || Buffer.byteLength(id) > 512 || seen.has(id)) continue;
    seen.add(id);
    attachments.push(attachment(message, item));
    if (attachments.length === 4) break;
  }

  const metadata: JsonObject = { attachments };

  if (message.media_group_id && Buffer.byteLength(message.media_group_id) <= 200)
    metadata.media_group_id = message.media_group_id;

  return metadata;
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
    metadata: telegramMedia(message),
    cursor: String(update.update_id + 1),
  };
}
