/** Shared SQL visibility rules. Archived owners remain readable. */
export const liveAgent = (owner: string): string =>
  `NOT EXISTS (SELECT 1 FROM agents live_owner WHERE live_owner.id = ${owner} AND live_owner.deleted_at IS NOT NULL)`;

export const liveSession = (session: string): string =>
  `NOT EXISTS (SELECT 1 FROM remote_sessions live_session WHERE live_session.id = ${session} AND NOT (${liveAgent('live_session.agent_id')}))`;

const directMessageOwner = (message: string): string => `
  ${liveAgent(`${message}.recipient_id`)}
  AND ${liveSession(`${message}.source_session_id`)}
  AND (${message}.session_id IS NULL OR ${liveSession(`${message}.session_id`)})`;

// Walk only this candidate's ancestors. UNION also terminates corrupt parent cycles.
export const liveMessage = `NOT EXISTS (
  WITH RECURSIVE ancestors(id) AS (
    SELECT bot_messages.id
    UNION
    SELECT parent.parent_id FROM bot_messages parent
      JOIN ancestors ON parent.id = ancestors.id
      WHERE parent.parent_id IS NOT NULL
  )
  SELECT 1 FROM ancestors
    JOIN bot_messages message_owner ON message_owner.id = ancestors.id
    WHERE NOT (${directMessageOwner('message_owner')})
)`;

export const liveTurn = (turn: string): string =>
  `${liveSession(`${turn}.session_id`)} AND NOT EXISTS (
    SELECT 1 FROM bot_messages
    WHERE bot_messages.id = CASE
      WHEN ${turn}.source_key LIKE 'bot-message:%' THEN substr(${turn}.source_key,13)
      WHEN ${turn}.source_key LIKE 'bot-result:%' THEN substr(${turn}.source_key,12)
    END
    AND NOT (${liveMessage})
  )`;

const liveBinding = (binding: string): string =>
  `EXISTS (SELECT 1 FROM channel_bindings live_binding WHERE live_binding.id = ${binding} AND (live_binding.session_id IS NULL OR ${liveSession('live_binding.session_id')}))`;

export const liveChannel: Record<string, string> = {
  channel_connections: `(agent_id IS NULL OR ${liveAgent('channel_connections.agent_id')})`,
  channel_bindings: `EXISTS (SELECT 1 FROM channel_connections connection WHERE connection.id = channel_bindings.connection_id AND (connection.agent_id IS NULL OR ${liveAgent('connection.agent_id')})) AND (session_id IS NULL OR ${liveSession('channel_bindings.session_id')})`,
  channel_events: `(binding_id IS NULL OR ${liveBinding('channel_events.binding_id')}) AND (turn_id IS NULL OR NOT EXISTS (SELECT 1 FROM session_turns event_turn WHERE event_turn.id = channel_events.turn_id AND NOT (${liveTurn('event_turn')}))) AND EXISTS (SELECT 1 FROM channel_connections connection WHERE connection.id = channel_events.connection_id AND (connection.agent_id IS NULL OR ${liveAgent('connection.agent_id')})) AND (admission_session_id IS NULL OR ${liveSession('channel_events.admission_session_id')})`,
  channel_deliveries: `(binding_id IS NULL OR ${liveBinding('channel_deliveries.binding_id')}) AND NOT EXISTS (SELECT 1 FROM session_turns turn WHERE channel_deliveries.source_key LIKE 'turn:%' AND turn.id = substr(channel_deliveries.source_key,6) AND NOT (${liveTurn('turn')})) AND NOT EXISTS (SELECT 1 FROM bot_messages WHERE channel_deliveries.source_key LIKE 'bot-result:%' AND bot_messages.id = substr(channel_deliveries.source_key,12) AND NOT (${liveMessage})) AND EXISTS (SELECT 1 FROM channel_connections connection WHERE connection.id = channel_deliveries.connection_id AND (connection.agent_id IS NULL OR ${liveAgent('connection.agent_id')}))`,
};
