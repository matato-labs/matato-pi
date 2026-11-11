import type { SessionRecord } from '../../shared/apiTypes.ts';

/** Keep transcript paths and runtime identifiers out of UI responses. */
export function sessionMetadata(session: SessionRecord): SessionRecord;
export function sessionMetadata(session: SessionRecord | undefined): SessionRecord | undefined;
export function sessionMetadata(session: SessionRecord | undefined): SessionRecord | undefined {
  if (!session) return undefined;

  return {
    id: session.id,
    name: session.name,
    agent_id: session.agent_id,
    status: session.status,
    pinned_at: session.pinned_at,
    archived_at: session.archived_at,
    unread_turn_ids: session.unread_turn_ids,
  };
}
