import Database from 'better-sqlite3';

import { join } from 'node:path';

import type { TestBed } from '../testBed.ts';

interface RetainedSession {
  id: string;
  session_file: string | null;
  pi_session_id: string | null;
}

interface RetainedTurn {
  id: string;
  session_id: string;
  source_kind: string;
  status: string;
  error: string | null;
}

interface RetainedWork {
  id: number;
  enabled: number;
}

interface RetainedConnection extends RetainedWork {
  state: string;
  epoch: number;
}

interface RetainedChannelWork {
  id: number;
  state: string;
}

/** Observe retained storage only; every test mutation must enter a public API. */
export function retainedData(bed: TestBed, agentId: number) {
  const sqlite = new Database(
    join(bed.environment.HOME!, '.config', 'matato-pi-dev', 'matato-pi.sqlite3'),
    { readonly: true, fileMustExist: true },
  );

  try {
    return {
      agent: sqlite
        .prepare<[number], { id: number; deleted_at: string | null }>(
          'SELECT id, deleted_at FROM agents WHERE id = ?',
        )
        .get(agentId),
      sessions: sqlite
        .prepare<[number], RetainedSession>(
          'SELECT id, session_file, pi_session_id FROM remote_sessions WHERE agent_id = ? ORDER BY id',
        )
        .all(agentId),
      turns: sqlite
        .prepare<[number], RetainedTurn>(
          `SELECT id, session_id, source_kind, status, error FROM session_turns
           WHERE session_id IN (SELECT id FROM remote_sessions WHERE agent_id = ?)
           ORDER BY inserted_at, id`,
        )
        .all(agentId),
      messages: sqlite
        .prepare<{ id: number }, { id: string; status: string; delivery_status: string }>(
          `SELECT id, status, delivery_status FROM bot_messages
           WHERE recipient_id = @id OR source_session_id IN
             (SELECT id FROM remote_sessions WHERE agent_id = @id)
           OR session_id IN (SELECT id FROM remote_sessions WHERE agent_id = @id)
           ORDER BY inserted_at, id`,
        )
        .all({ id: agentId }),
      automations: sqlite
        .prepare<[number], RetainedWork>(
          'SELECT id, enabled FROM automations WHERE agent_id = ? ORDER BY id',
        )
        .all(agentId),
      webhooks: sqlite
        .prepare<[number], { id: string; enabled: number }>(
          'SELECT id, enabled FROM webhooks WHERE agent_id = ? ORDER BY id',
        )
        .all(agentId),
      connections: sqlite
        .prepare<[number], RetainedConnection>(
          'SELECT id, enabled, state, epoch FROM channel_connections WHERE agent_id = ? ORDER BY id',
        )
        .all(agentId),
      bindings: sqlite
        .prepare<[number], RetainedChannelWork>(
          `SELECT id, state FROM channel_bindings WHERE connection_id IN
           (SELECT id FROM channel_connections WHERE agent_id = ?) ORDER BY id`,
        )
        .all(agentId),
      events: sqlite
        .prepare<[number], RetainedChannelWork>(
          `SELECT id, state FROM channel_events WHERE connection_id IN
           (SELECT id FROM channel_connections WHERE agent_id = ?) ORDER BY id`,
        )
        .all(agentId),
      deliveries: sqlite
        .prepare<[number], RetainedChannelWork>(
          `SELECT id, state FROM channel_deliveries WHERE connection_id IN
           (SELECT id FROM channel_connections WHERE agent_id = ?) ORDER BY id`,
        )
        .all(agentId),
    };
  } finally {
    sqlite.close();
  }
}
