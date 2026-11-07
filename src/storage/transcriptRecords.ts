import { readSync } from 'node:fs';

import type { JsonObject, JsonValue, Message, ThinkingLevel } from '../domain/sessions/index.ts';

export type TranscriptEntry = {
  type: string;
  id?: string;
  parentId?: string | null;
  version?: number;
  message?: Message;
  provider?: string;
  modelId?: string;
  thinkingLevel?: ThinkingLevel;
};

export type RecordPosition = { offset: number; length: number };

/**
 * Processes one decoded, nonblank transcript record.
 * @param entry - Decoded record with validated type and identity fields.
 * @param position - Byte range excluding the newline delimiter.
 * @returns Nothing.
 */
type RecordVisitor = (entry: TranscriptEntry, position: RecordPosition) => void;

type PendingRecord = RecordPosition & { chunks: Array<Buffer> };

const maxRecordBytes = 33_554_432;

/**
 * Scans a fixed byte range of newline-delimited transcript records in order.
 * @param fd - Open file descriptor owned by the caller.
 * @param size - Number of bytes to scan from the start of the file.
 * @param visit - Callback for each nonblank decoded record.
 * @returns Nothing.
 * @throws If reads fail, data is truncated, a record exceeds 32 MiB, or decoding fails.
 * @throws Propagates errors from the visitor.
 */
export function scanRecords(fd: number, size: number, visit: RecordVisitor): void {
  const pending: PendingRecord = { offset: 0, length: 0, chunks: [] };
  let position = 0;

  while (position < size) {
    const chunk = Buffer.allocUnsafe(Math.min(65_536, size - position));
    const count = readSync(fd, chunk, 0, chunk.length, position);
    if (!count) throw new Error('Truncated transcript');

    scanChunk(chunk.subarray(0, count), pending, visit);
    position += count;
  }

  if (pending.length) finishRecord(pending, visit);
}

function scanChunk(chunk: Buffer, pending: PendingRecord, visit: RecordVisitor): void {
  let start = 0;
  let end = chunk.indexOf(10);

  while (end !== -1) {
    appendChunk(pending, chunk.subarray(start, end));
    finishRecord(pending, visit);
    start = end + 1;
    end = chunk.indexOf(10, start);
  }

  appendChunk(pending, chunk.subarray(start));
}

function appendChunk(pending: PendingRecord, chunk: Buffer): void {
  pending.length += chunk.length;
  if (pending.length > maxRecordBytes) throw new Error('Transcript record exceeds 32 MiB');

  pending.chunks.push(chunk);
}

function finishRecord(pending: PendingRecord, visit: RecordVisitor): void {
  const position = { offset: pending.offset, length: pending.length };
  const line = Buffer.concat(pending.chunks, pending.length).toString('utf8');

  pending.offset += pending.length + 1;
  pending.length = 0;
  pending.chunks = [];

  if (line.trim() !== '') visit(decodeEntry(line), position);
}

/**
 * Reads and decodes a previously indexed transcript record.
 * @param fd - Open file descriptor owned by the caller.
 * @param position - Byte offset and length of the record, excluding its newline.
 * @returns The decoded record with validated type and identity fields.
 * @throws If reads fail, the byte range is truncated, or decoding fails.
 */
export function readRecord(fd: number, position: RecordPosition): TranscriptEntry {
  const buffer = Buffer.allocUnsafe(position.length);
  let count = 0;

  while (count < buffer.length) {
    const read = readSync(fd, buffer, count, buffer.length - count, position.offset + count);
    if (!read) throw new Error('Truncated transcript');

    count += read;
  }

  return decodeEntry(buffer.toString('utf8'));
}

function decodeEntry(line: string): TranscriptEntry {
  const value = JSON.parse(line) as JsonValue;
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid transcript entry');
  if (typeof value.type !== 'string') throw new Error('Invalid transcript entry type');

  validateEntryIdentity(value);

  return value as TranscriptEntry;
}

function validateEntryIdentity(value: JsonObject): void {
  if (value.id !== undefined && typeof value.id !== 'string')
    throw new Error('Invalid entry identity');
  if (value.parentId !== undefined && value.parentId !== null && typeof value.parentId !== 'string')
    throw new Error('Invalid parent identity');
}
