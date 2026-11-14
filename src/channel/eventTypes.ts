import type { ChannelContext } from '../domain/sessions/index.ts';

import type { JsonValue } from './jsonTypes.ts';

export interface NormalizedEvent {
  event_key: string;
  kind: 'message' | 'interaction' | 'reaction' | 'edit' | 'delete';
  actor_key: string;
  actor_type?: ChannelContext['actorType'];
  audience?: ChannelContext['audience'];
  channel_key: string;
  guild_key?: string;
  thread_key?: string;
  external_message_key?: string;
  text: string;
  cursor?: string;
  conversation_start?: boolean;
  [key: string]: JsonValue | undefined;
}

export interface PreparedInput {
  message: string;
  channelContext?: ChannelContext;
}

export interface ChannelEvent {
  id: number;
  connection_id: number;
  binding_id: number | null;
  event_key: string;
  connection_epoch: number;
  binding_epoch: number | null;
  payload: NormalizedEvent;
  state: string;
  turn_id: string | null;
  admission_session_id: string | null;
  interaction_ack_state: string | null;
  error: string | null;
  inserted_at: string;
  updated_at: string;
}
