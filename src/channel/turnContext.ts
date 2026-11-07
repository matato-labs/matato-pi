import type { ChannelContext } from '../domain/sessions/index.ts';

import type { ChannelEvent, PreparedInput } from './eventTypes.ts';

import type { Connection } from './connectionTypes.ts';

/** Replace any prepared identity with the authorized event's identity. */
export function channelTurnInput(connection: Connection, event: ChannelEvent): PreparedInput {
  return {
    ...(event.prepared_input ?? { message: event.payload.text }),
    channelContext: channelTurnContext(connection, event),
  };
}

/** Build identity only from the authorized provider event, never prepared content. */
export function channelTurnContext(connection: Connection, event: ChannelEvent): ChannelContext {
  const payload = event.payload;

  return {
    platform: connection.provider,
    actorId: payload.actor_key,
    actorType: payload.actor_type ?? 'unknown',
    audience: payload.audience ?? 'unknown',
    channelId: payload.channel_key,
    ...(payload.guild_key ? { guildId: payload.guild_key } : {}),
    ...(payload.thread_key ? { threadId: payload.thread_key } : {}),
  };
}
