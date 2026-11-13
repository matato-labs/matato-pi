import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Message, Turn } from '../../../src/domain/sessions/types.ts';
import type { TestBed } from '../testBed.ts';

type SavedTurn = Pick<Turn, 'id' | 'status' | 'error'> & {
  result: string | null;
  response: string | null;
};

export function transportEvidence(bed: TestBed, sessionId: string) {
  const sqlite = new Database(
    join(bed.environment.HOME!, '.config', 'matato-pi-dev', 'matato-pi.sqlite3'),
    { readonly: true, fileMustExist: true },
  );
  try {
    const session = sqlite
      .prepare<Array<string>, { session_file: string | null }>(
        'SELECT session_file FROM remote_sessions WHERE id = ?',
      )
      .get(sessionId);
    if (!session?.session_file) throw new Error('Session transcript is missing');
    const messages = readFileSync(session.session_file, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string; message?: Message })
      .flatMap((entry) => (entry.type === 'message' && entry.message ? [entry.message] : []));
    const turns = sqlite
      .prepare<Array<string>, SavedTurn>(
        'SELECT id, status, error, result, response FROM session_turns WHERE session_id = ? ORDER BY inserted_at, id',
      )
      .all(sessionId);
    return { messages, turns };
  } finally {
    sqlite.close();
  }
}
