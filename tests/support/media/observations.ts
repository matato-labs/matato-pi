import Database from 'better-sqlite3';

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { MediaBed } from './fixtures.ts';

interface MediaEventRow {
  id: number;
  messageId: string;
  state: string;
  preparedInput: string | null;
  artifacts: string;
  turnId: string | null;
  error: string | null;
}

/** Read-only SQLite and filesystem observations; mutations enter provider traffic or the public API. */
export function mediaState(bed: MediaBed) {
  const sqlite = new Database(join(dirname(bed.mediaRoot), 'matato-pi.sqlite3'), {
    readonly: true,
    fileMustExist: true,
  });

  try {
    const events = sqlite
      .prepare<Array<never>, MediaEventRow>(`
      SELECT id, json_extract(payload, '$.external_message_key') AS messageId,
        state, prepared_input AS preparedInput, media_artifacts AS artifacts,
        turn_id AS turnId, error FROM channel_events ORDER BY id
    `)
      .all()
      .map((event) => ({
        ...event,
        artifacts: JSON.parse(event.artifacts) as Record<string, boolean>,
      }));
    const turns = sqlite
      .prepare<Array<never>, { id: string; status: string }>(
        'SELECT id, status FROM session_turns ORDER BY inserted_at, id',
      )
      .all();
    const sessions = sqlite
      .prepare<Array<never>, { id: string; session_file: string | null }>(
        'SELECT id, session_file FROM remote_sessions ORDER BY id',
      )
      .all()
      .map((session) => ({
        ...session,
        transcript: session.session_file ? readFileSync(session.session_file, 'utf8') : '',
      }));

    return { events, turns, sessions };
  } finally {
    sqlite.close();
  }
}

export function transportAttempts(bed: MediaBed): Array<{ hostname: string }> {
  const path = join(bed.environment.HOME!, 'mediaAttempts.jsonl');
  return existsSync(path)
    ? readFileSync(path, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { hostname: string })
    : [];
}

export function mediaFiles(bed: MediaBed): Array<string> {
  return existsSync(bed.mediaRoot) ? readdirSync(bed.mediaRoot).sort() : [];
}
