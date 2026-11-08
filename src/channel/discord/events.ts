import { createHash } from 'node:crypto';

import type { JsonObject, JsonValue } from '../jsonTypes.ts';

import type { NormalizedEvent } from '../eventTypes.ts';

export interface DiscordUser {
  id: string;
  bot?: boolean;
  username?: string;
}

export interface DiscordAttachment {
  id: string;
  url?: string;
  filename?: string;
  size?: number;
  content_type?: string;
}

export interface DiscordMessage {
  id: string;
  channel_id: string;
  guild_id?: string;
  author?: DiscordUser;
  content?: string;
  webhook_id?: string | null;
  mentions?: Array<DiscordUser>;
  attachments?: Array<DiscordAttachment>;
}

export interface DiscordInteraction {
  id: string;
  channel_id: string;
  guild_id?: string;
  type: number;
  token?: string;
  member?: { user?: DiscordUser };
  user?: DiscordUser;
  data?: {
    name?: string;
    custom_id?: string;
    options?: Array<{ name: string; value?: JsonValue }>;
  };
}

export interface DiscordReaction {
  channel_id: string;
  guild_id?: string;
  message_id: string;
  user_id: string;
  emoji: { name?: string | null; id?: string | null };
}

export type DiscordEvent =
  | { name: 'MESSAGE_CREATE' | 'MESSAGE_UPDATE'; data: DiscordMessage }
  | { name: 'INTERACTION_CREATE'; data: DiscordInteraction }
  | { name: 'MESSAGE_REACTION_ADD' | 'MESSAGE_REACTION_REMOVE'; data: DiscordReaction };

interface Attributes {
  actor: string;
  id: string;
  text: string;
  kind: NormalizedEvent['kind'];
  metadata: JsonObject;
}

function messageAttributes(message: DiscordMessage, kind: 'message' | 'edit'): Attributes | null {
  if (message.author?.bot || message.webhook_id != null) return null;

  return {
    actor: message.author?.id ?? '',
    id: message.id,
    text: message.content ?? '',
    kind,
    metadata: {
      mentions: (message.mentions ?? []).map((user) => user.id),
      attachments: (message.attachments ?? []).slice(0, 10).map((item) => ({
        provider: 'discord',
        channel_id: message.channel_id,
        message_id: message.id,
        id: item.id,
        url: item.url ?? null,
        filename: item.filename ?? null,
        size: item.size ?? null,
        content_type: item.content_type ?? null,
      })),
    },
  };
}

function interactionAttributes(interaction: DiscordInteraction): Attributes {
  const command = interaction.data;
  let text = (interaction.type === 2 ? '/' : '') + (command?.name ?? command?.custom_id ?? '');

  for (const option of command?.options ?? [])
    text += ` ${option.name}:${JSON.stringify(option.value ?? null)}`;

  return {
    actor: (interaction.user ?? interaction.member?.user)?.id ?? '',
    id: interaction.id,
    text,
    kind: 'interaction',
    // Tokens never cross the normalization boundary into persistent events.
    metadata: { interaction_id: interaction.id, interaction_type: interaction.type },
  };
}

function attributes(event: DiscordEvent): Attributes | null {
  switch (event.name) {
    case 'MESSAGE_CREATE':
      return messageAttributes(event.data, 'message');
    case 'MESSAGE_UPDATE':
      return messageAttributes(event.data, 'edit');
    case 'INTERACTION_CREATE':
      return interactionAttributes(event.data);
    default:
      return {
        actor: event.data.user_id,
        id: event.data.message_id,
        text: '',
        kind: 'reaction',
        metadata: {
          emoji: event.data.emoji.name ?? null,
          emoji_id: event.data.emoji.id ?? '',
          removed: event.name === 'MESSAGE_REACTION_REMOVE',
        },
      };
  }
}

/**
 * Converts a supported gateway dispatch into a credential-free channel payload.
 * @param event - Message, interaction or reaction dispatch.
 * @param sequence - Gateway sequence identity used to distinguish updates and reactions.
 * @returns Normalized event, or null for bots, webhooks or missing provider identities.
 */
export function normalizeDiscord(event: DiscordEvent, sequence = ''): NormalizedEvent | null {
  const values = attributes(event);

  if (!values || !event.data.channel_id || !values.actor || !values.id) return null;

  const key =
    event.name === 'MESSAGE_CREATE' || event.name === 'INTERACTION_CREATE'
      ? values.id
      : createHash('sha256')
          .update(JSON.stringify([event.name, values, sequence]))
          .digest('base64url');

  return {
    event_key: `discord:${event.name}:${key}`,
    kind: values.kind,
    actor_key: values.actor,
    actor_type: 'user',
    // Guild routes are shared; a missing guild alone does not prove a one-to-one DM.
    audience: event.data.guild_id ? 'shared' : 'unknown',
    external_message_key: values.id,
    channel_key: event.data.channel_id,
    source_channel_key: event.data.channel_id,
    guild_key: event.data.guild_id ?? '',
    thread_key: '',
    text: values.text,
    metadata: values.metadata,
    cursor: sequence,
  };
}
