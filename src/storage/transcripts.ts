import { mkdirSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { newView } from '../domain/sessions/index.js';
import type { Session, SessionView, TranscriptsPort } from '../domain/sessions/index.js';
import { readTranscript } from './transcriptReader.js';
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

export function createTranscripts(options: {
  sessionRoot: string;
  storageRoot: string;
}): TranscriptsPort {
  const sessionRoot = resolve(options.sessionRoot);
  const storageRoot = resolve(options.storageRoot);
  const validate = (path: string, source: string): string => {
    let canonical: string;
    let exists = true;
    try {
      canonical = realpathSync(path);
    } catch {
      exists = false;
      try {
        canonical = join(realpathSync(dirname(path)), path.split(/[\\/]/).at(-1)!);
      } catch {
        throw new Error('Invalid session path');
      }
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
  return {
    validate,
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
          cwd: realpathSync(storageRoot),
        }) + '\n',
        { flag: 'wx', mode: 0o600 },
      );
      return file;
    },
    removeCreated(path) {
      unlinkSync(validate(path, 'general'));
    },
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
