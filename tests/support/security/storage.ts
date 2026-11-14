import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import Database from 'better-sqlite3';
import type { ExpectStatic } from 'vitest';

import type { TestBed } from '../testBed.ts';

export function expectDatabaseRedacted(
  bed: TestBed,
  values: Array<string>,
  expect: ExpectStatic,
): void {
  const path = join(bed.environment.HOME!, '.config', 'matato-pi-dev', 'matato-pi.sqlite3');
  const files = [path, `${path}-wal`, `${path}-shm`]
    .filter(existsSync)
    .map((file) => readFileSync(file));
  expect(files.length).toBeGreaterThan(0);
  for (const value of values)
    expect(files.some((file) => file.includes(Buffer.from(value)))).toBe(false);
}

export function expectStoredCapability(
  bed: TestBed,
  capability: { webhook: { id: string }; token: string },
  tokens: Array<string>,
  expect: ExpectStatic,
): void {
  const path = join(bed.environment.HOME!, '.config', 'matato-pi-dev', 'matato-pi.sqlite3');
  const sqlite = new Database(path, { readonly: true, fileMustExist: true });
  try {
    expect(
      sqlite
        .prepare<[string], { token_hash: string }>('SELECT token_hash FROM webhooks WHERE id = ?')
        .get(capability.webhook.id),
    ).toEqual({ token_hash: createHash('sha256').update(capability.token).digest('hex') });
    expectDatabaseRedacted(bed, tokens, expect);
  } finally {
    sqlite.close();
  }
}
