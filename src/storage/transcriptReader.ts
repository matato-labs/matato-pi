import { closeSync, constants, fstatSync, openSync } from 'node:fs';

import {
  addTokenUsage,
  tokenUsage,
  capMessage,
  hydrate,
  newView,
} from '../domain/sessions/index.ts';
import type { Message, SessionView } from '../domain/sessions/index.ts';

import {
  readRecord,
  scanRecords,
  type RecordPosition,
  type TranscriptEntry,
} from './transcriptRecords.ts';

type Header = TranscriptEntry & { id: string };

type IndexedEntry = RecordPosition & Pick<TranscriptEntry, 'type' | 'id' | 'parentId'>;

type TranscriptIndex = { header?: Header; entries: Array<IndexedEntry> };

/**
 * Restores the last persisted transcript branch without following a final symlink.
 * @param path - Transcript file path; callers must enforce allowed storage roots.
 * @param expected - Required session ID, or null to accept the header ID.
 * @param interrupted - Whether the restored view represents interrupted execution.
 * @returns A hydrated stopped or interrupted session view.
 * @throws If the file cannot be read or its records, header, identity, or tree are invalid.
 */
export function readTranscript(
  path: string,
  expected: string | null,
  interrupted: boolean,
): SessionView {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);

  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('Invalid transcript file');

    const { header, entries } = indexTranscript(fd, stat.size, expected);
    const view = restoreBranch(fd, savedBranch(entries, header.version ?? 1), interrupted);

    return {
      ...view,
      status: interrupted ? 'interrupted' : 'stopped',
      session_file: path,
      session_id: header.id,
    };
  } finally {
    closeSync(fd);
  }
}

function indexTranscript(
  fd: number,
  size: number,
  expected: string | null,
): { header: Header; entries: Array<IndexedEntry> } {
  const index: TranscriptIndex = { entries: [] };

  scanRecords(fd, size, (entry, position) => {
    if (!index.header) {
      index.header = sessionHeader(entry, expected);

      return;
    }

    index.entries.push({ ...position, type: entry.type, id: entry.id, parentId: entry.parentId });
  });

  return { header: sessionHeader(index.header, expected), entries: index.entries };
}

function sessionHeader(header: TranscriptEntry | undefined, expected: string | null): Header {
  if (!header || header.type !== 'session' || !header.id) throw new Error('Missing session header');
  if (![1, 2, 3].includes(header.version ?? 1)) throw new Error('Invalid session version');
  if (expected !== null && header.id !== expected) throw new Error('Invalid session identity');

  return { ...header, id: header.id };
}

function savedBranch(entries: Array<IndexedEntry>, version: number): Array<IndexedEntry> {
  if (version === 1 || entries.length === 0) return entries;

  const byId = indexTree(entries);
  const checked = new Set<string>();
  entries.forEach((entry) => validateAncestors(entry, byId, checked));

  const branch: Array<IndexedEntry> = [];

  // shortcut: offline reads use the last persisted leaf; resume Pi for unsaved tree navigation.
  let entry: IndexedEntry | undefined = entries.at(-1);

  while (entry) {
    branch.push(entry);
    entry = parentEntry(entry, byId);
  }

  return branch.reverse();
}

function indexTree(entries: Array<IndexedEntry>): Map<string, IndexedEntry> {
  const byId = new Map<string, IndexedEntry>();

  for (const entry of entries) {
    if (!entry.id || byId.has(entry.id)) throw new Error('Invalid transcript tree');

    byId.set(entry.id, entry);
  }

  return byId;
}

function parentEntry(
  entry: IndexedEntry,
  byId: Map<string, IndexedEntry>,
): IndexedEntry | undefined {
  if (entry.parentId === undefined || entry.parentId === null) return undefined;

  const parent = byId.get(entry.parentId);
  if (!parent) throw new Error('Invalid transcript branch');

  return parent;
}

function validateAncestors(
  entry: IndexedEntry,
  byId: Map<string, IndexedEntry>,
  checked: Set<string>,
): void {
  const pending = new Set<string>();
  let current: IndexedEntry | undefined = entry;

  while (current && !checked.has(current.id!)) {
    if (pending.has(current.id!)) throw new Error('Invalid transcript branch');

    pending.add(current.id!);
    current = parentEntry(current, byId);
  }

  pending.forEach((id) => checked.add(id));
}

function restoreBranch(fd: number, branch: Array<IndexedEntry>, interrupted: boolean): SessionView {
  let view = newView(interrupted);
  const messages: Array<Message> = [];
  let usage = tokenUsage([], null);

  for (const position of branch) {
    if (!['message', 'model_change', 'thinking_level_change'].includes(position.type)) continue;

    const entry = readRecord(fd, position);
    if (entry.type === 'message' && entry.message) {
      usage = addTokenUsage(usage, entry.message);
      messages.push(capMessage(entry.message));
    }
    view = restoreModel(view, entry);
  }

  return { ...hydrate(view, messages), token_usage: usage };
}

function restoreModel(view: SessionView, entry: TranscriptEntry): SessionView {
  if (entry.type === 'model_change' && entry.provider && entry.modelId)
    view.model = { provider: entry.provider, id: entry.modelId };
  if (entry.type === 'thinking_level_change' && entry.thinkingLevel)
    view.thinking_level = entry.thinkingLevel;

  return view;
}
