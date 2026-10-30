import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { hydrate, newView } from '../domain/sessions/index.js';
import type {
  JsonObject,
  JsonValue,
  Message,
  Session,
  SessionView,
  ThinkingLevel,
  TranscriptsPort,
} from '../domain/sessions/index.js';

type TranscriptEntry = {
  type: string;
  id?: string;
  parentId?: string | null;
  version?: number;
  message?: Message;
  provider?: string;
  modelId?: string;
  thinkingLevel?: ThinkingLevel;
};
const interruptedStatuses = ['starting', 'working', 'waiting_for_input', 'retrying', 'compacting', 'interrupted'];
const inside = (root: string, path: string): boolean => {
  const part = relative(root, path);
  return (
    part !== '' &&
    part !== '..' &&
    !part.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) &&
    !isAbsolute(part)
  );
};

export function createTranscripts(options: { sessionRoot: string; storageRoot: string }): TranscriptsPort {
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
    const roots = [sessionRoot, ...(source === 'automation' ? [join(storageRoot, 'sessions', 'automations')] : [])];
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
        const entries = readEntries(path);
        const header = sessionHeader(entries.shift(), session.pi_session_id);
        const branch = savedBranch(entries, header.version ?? 1);
        const interrupted = interruptedStatuses.includes(session.status);
        let view = hydrate(
          newView(interrupted),
          branch.flatMap((entry) => (entry.type === 'message' && entry.message ? [entry.message] : [])),
        );
        view = { ...view, status: interrupted ? 'interrupted' : 'stopped', session_file: path, session_id: header.id };
        return restoreModel(view, branch);
      } catch {
        throw new Error('Saved transcript is unavailable or invalid. Restore the file before resuming.');
      }
    },
  };
}
function readEntries(path: string): Array<TranscriptEntry> {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 33_554_432) throw new Error('Invalid transcript size');
    const body = readFileSync(fd, 'utf8');
    if (Buffer.byteLength(body) > 33_554_432) throw new Error('Invalid transcript size');
    return body
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map(decodeEntry);
  } finally {
    closeSync(fd);
  }
}
function decodeEntry(line: string): TranscriptEntry {
  const value = JSON.parse(line) as JsonValue;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid transcript entry');
  if (typeof value.type !== 'string') throw new Error('Invalid transcript entry type');
  validateEntryIdentity(value);
  return value as TranscriptEntry;
}
function validateEntryIdentity(value: JsonObject): void {
  if (value.id !== undefined && typeof value.id !== 'string') throw new Error('Invalid entry identity');
  if (value.parentId !== undefined && value.parentId !== null && typeof value.parentId !== 'string')
    throw new Error('Invalid parent identity');
}
function sessionHeader(header: TranscriptEntry | undefined, expected: string | null): TranscriptEntry & { id: string } {
  if (!header || header.type !== 'session' || !header.id) throw new Error('Missing session header');
  if (![1, 2, 3].includes(header.version ?? 1)) throw new Error('Invalid session version');
  if (expected !== null && header.id !== expected) throw new Error('Invalid session identity');
  return { ...header, id: header.id };
}
function restoreModel(view: SessionView, branch: Array<TranscriptEntry>): SessionView {
  for (const entry of branch) {
    if (entry.type === 'model_change' && entry.provider && entry.modelId)
      view.model = { provider: entry.provider, id: entry.modelId };
    if (entry.type === 'thinking_level_change' && entry.thinkingLevel) view.thinking_level = entry.thinkingLevel;
  }
  return view;
}
function savedBranch(entries: Array<TranscriptEntry>, version: number): Array<TranscriptEntry> {
  if (version === 1 || entries.length === 0) return entries;
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  if (byId.has(undefined) || byId.size !== entries.length) throw new Error('Invalid transcript tree');
  const branch: Array<TranscriptEntry> = [];
  const seen = new Set<string>();
  // shortcut: offline reads use the last persisted leaf; resume Pi for unsaved tree navigation.
  let id = entries.at(-1)!.id;
  while (id) {
    const entry = byId.get(id);
    if (!entry || seen.has(id)) throw new Error('Invalid transcript branch');
    seen.add(id);
    branch.push(entry);
    id = entry.parentId ?? undefined;
  }
  return branch.reverse();
}
