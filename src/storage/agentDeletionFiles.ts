import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, realpathSync, renameSync, unlinkSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import type { TranscriptsPort } from '../domain/sessions/index.js';

import type { AppDatabase } from './database.js';

export interface DeletionMedia {
  root: string;
  localPath(id: string): string;
  delete(id: string): void;
}

interface DeletionFile {
  original: string;
  staged: string;
  agent_id: number;
  source: string;
}

/** Persist ownership before moving files; keep failed cleanup available for retry. */
export function createDeletionFiles(
  database: AppDatabase,
  transcripts: TranscriptsPort,
  media: DeletionMedia,
) {
  const { sqlite } = database;
  const list = (id?: number) =>
    sqlite
      .prepare<{ id: number | null }, DeletionFile>(
        'SELECT * FROM agent_deletion_files WHERE @id IS NULL OR agent_id = @id',
      )
      .all({ id: id ?? null });

  function recover(id?: number): number {
    const files = list(id);

    for (const file of files) {
      const exists = sqlite.prepare('SELECT 1 FROM agents WHERE id = ?').get(file.agent_id);

      if (file.source === 'media') {
        validateMediaPath(file, media);
        if (!exists) media.delete(basename(file.original));
      } else {
        recoverTranscript(file, Boolean(exists), transcripts);
      }
      sqlite.prepare('DELETE FROM agent_deletion_files WHERE original = ?').run(file.original);
    }

    return files.length;
  }

  return {
    recover,
    stage(id: number, artifacts: Array<string>): void {
      const files = transcriptFiles(database, transcripts, id);

      for (const artifact of new Set(artifacts)) {
        const original = join(resolve(media.root), artifact);
        const file = { original, staged: original, agent_id: id, source: 'media' };

        validateMediaPath(file, media);
        if (!lstatSync(original, { throwIfNoEntry: false })) continue;
        if (media.localPath(artifact) !== original) throw new Error('Invalid media path');
        files.push(file);
      }
      sqlite.transaction(() => {
        const insert = sqlite.prepare(`INSERT INTO agent_deletion_files
          (original, staged, agent_id, source) VALUES (@original, @staged, @agent_id, @source)`);

        for (const file of files) insert.run(file);
      })();

      for (const file of files) {
        if (file.source !== 'media') renameSync(file.original, file.staged);
      }
    },
  };
}

function validateMediaPath(file: DeletionFile, media: DeletionMedia): void {
  const id = basename(file.original);

  if (
    !/^[A-Za-z0-9_-]{32}$/.test(id) ||
    file.original !== join(resolve(media.root), id) ||
    file.staged !== file.original
  )
    throw new Error('Invalid media path');
}

function recoverTranscript(
  file: DeletionFile,
  restore: boolean,
  transcripts: TranscriptsPort,
): void {
  validateStagedPath(file);
  const staged = lstatSync(file.staged, { throwIfNoEntry: false });

  if (!staged) {
    checkUnstagedTranscript(file, restore, transcripts);
    return;
  }
  if (staged.isSymbolicLink() || transcripts.validate(file.staged, file.source) !== file.staged)
    throw new Error('Invalid staged transcript path');
  if (lstatSync(file.original, { throwIfNoEntry: false }))
    throw new Error('Transcript restore would overwrite a file');
  if (restore) renameSync(file.staged, file.original);
  else unlinkSync(file.staged);
}

function validateStagedPath(file: DeletionFile): void {
  if (
    !file.staged.startsWith(`${file.original}.delete-`) ||
    !/^[a-f0-9-]{36}$/.test(file.staged.slice(file.original.length + 8)) ||
    realpathSync(dirname(file.original)) !== dirname(file.original)
  )
    throw new Error('Invalid staged transcript path');
}

function checkUnstagedTranscript(
  file: DeletionFile,
  restore: boolean,
  transcripts: TranscriptsPort,
): void {
  const original = lstatSync(file.original, { throwIfNoEntry: false });

  if (!original) {
    if (restore) throw new Error('Transcript restore file is missing');
    return;
  }
  if (
    !restore ||
    original.isSymbolicLink() ||
    transcripts.validate(file.original, file.source) !== file.original
  )
    throw new Error('Invalid original transcript path');
}

function transcriptFiles(
  database: AppDatabase,
  transcripts: TranscriptsPort,
  id: number,
): Array<DeletionFile> {
  const files = database.sqlite
    .prepare<[], { session_file: string; source: string; agent_id: number }>(
      'SELECT session_file, source, agent_id FROM remote_sessions WHERE session_file IS NOT NULL',
    )
    .all();
  const owned = new Map<string, DeletionFile>();

  for (const file of files.filter((item) => item.agent_id === id)) {
    const stat = lstatSync(file.session_file, { throwIfNoEntry: false });

    if (!stat) continue;
    if (stat.isSymbolicLink()) throw new Error('Invalid session path');

    const original = transcripts.validate(file.session_file, file.source);
    const shared = files.some(
      (other) =>
        other.agent_id !== id &&
        existsSync(other.session_file) &&
        realpathSync(other.session_file) === original,
    );

    if (shared) throw new Error('Transcript belongs to another bot');
    owned.set(original, {
      original,
      staged: `${original}.delete-${randomUUID()}`,
      agent_id: id,
      source: file.source,
    });
  }

  return [...owned.values()];
}
