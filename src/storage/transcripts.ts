import { mkdirSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

import { newView } from '../domain/sessions/index.ts';
import type { Session, SessionView, TranscriptsPort } from '../domain/sessions/index.ts';

import { readTranscript } from './transcriptReader.ts';

const interruptedStatuses = [
  'starting',
  'working',
  'waiting_for_input',
  'retrying',
  'compacting',
  'interrupted',
];

const inside = (root: string, path: string): boolean => {
  const part = relative(root, path);

  return (
    part !== '' &&
    part !== '..' &&
    !part.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) &&
    !isAbsolute(part)
  );
};

function missingTranscriptPath(path: string): string {
  try {
    return join(realpathSync(dirname(path)), path.split(/[\\/]/).at(-1)!);
  } catch {
    throw new Error('Invalid session path');
  }
}

function transcriptValidator(sessionRoot: string, storageRoot: string) {
  /**
   * Resolves an existing transcript within the roots allowed for its source.
   * @param path - Transcript file path to canonicalize.
   * @param source - Session source; automation also permits the automation root.
   * @returns The canonical path of a regular file inside an allowed root.
   * @throws If the path escapes allowed roots, is missing, or is not a regular file.
   */
  return (path: string, source: string): string => {
    let canonical: string;
    let exists = true;

    try {
      canonical = realpathSync(path);
    } catch {
      exists = false;

      canonical = missingTranscriptPath(path);
    }

    const roots = [
      sessionRoot,
      ...(source === 'automation' ? [join(storageRoot, 'sessions', 'automations')] : []),
    ];
    const allowed = roots.some((root) => {
      try {
        return inside(realpathSync(root), canonical);
      } catch {
        return false;
      }
    });

    if (!allowed) throw new Error('Invalid session path');
    if (!exists) throw new Error('Session file not found');
    if (!statSync(canonical).isFile()) throw new Error('Invalid session path');

    return canonical;
  };
}

/**
 * Creates filesystem transcript operations with source-specific path containment.
 * @param options - Transcript root, storage root, and optional working directory for new headers.
 * @returns Transcript creation, validation, removal, and offline reading operations.
 */
export function createTranscripts(options: {
  sessionRoot: string;
  storageRoot: string;
  workingDirectory?: string;
}): TranscriptsPort {
  const sessionRoot = resolve(options.sessionRoot);
  const storageRoot = resolve(options.storageRoot);
  const validate = transcriptValidator(sessionRoot, storageRoot);

  return {
    /**
     * Resolves an existing transcript within the roots allowed for its source.
     * @param path - Transcript file path to canonicalize.
     * @param source - Session source; automation also permits the automation root.
     * @returns The canonical path of a regular file inside an allowed root.
     * @throws If the path escapes allowed roots, is missing, or is not a regular file.
     */
    validate,

    /**
     * Exclusively creates a private version-3 transcript header.
     * @param sessionId - Twelve-character base64url ID used for the filename.
     * @param piId - Pi session identity stored in the header.
     * @returns The created transcript's absolute path.
     * @throws If metadata is invalid, the file exists, or filesystem operations fail.
     */
    create(sessionId, piId) {
      if (!/^[A-Za-z0-9_-]{12}$/.test(sessionId)) throw new Error('Invalid session metadata');

      mkdirSync(storageRoot, { recursive: true, mode: 0o700 });
      mkdirSync(sessionRoot, { recursive: true, mode: 0o700 });

      const file = join(realpathSync(sessionRoot), `${sessionId}.jsonl`);
      writeFileSync(
        file,
        JSON.stringify({
          type: 'session',
          version: 3,
          id: piId,
          timestamp: new Date().toISOString(),
          cwd: realpathSync(options.workingDirectory ?? storageRoot),
        }) + '\n',
        { flag: 'wx', mode: 0o600 },
      );

      return file;
    },

    /**
     * Removes a transcript after validating it against the general session root.
     * @param path - Path of the transcript to remove.
     * @returns Nothing.
     * @throws If validation or file removal fails.
     */
    removeCreated(path) {
      unlinkSync(validate(path, 'general'));
    },

    /**
     * Restores a saved session, or an empty stopped view when no transcript is set.
     * @param session - Session metadata used for path, identity, and interruption checks.
     * @returns The offline session view.
     * @throws If path validation fails or the transcript cannot be restored.
     */
    read(session: Session): SessionView {
      if (!session.session_file) return { ...newView(), status: 'stopped' };

      const path = validate(session.session_file, session.source);

      try {
        return readTranscript(
          path,
          session.pi_session_id,
          interruptedStatuses.includes(session.status),
        );
      } catch {
        throw new Error(
          'Saved transcript is unavailable or invalid. Restore the file before resuming.',
        );
      }
    },
  };
}
