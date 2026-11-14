import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { TestBed } from '../testBed.ts';

type Operation = 'probe' | 'get' | 'set' | 'delete';

export function failKeyring(bed: TestBed, operation?: Operation, message = ''): void {
  const path = join(bed.environment.HOME!, 'testKeyringFailure.json');
  if (operation) writeFileSync(path, JSON.stringify({ operation, message }));
  else rmSync(path, { force: true });
}

export function keyringAccesses(bed: TestBed): Array<{ operation: Operation; store?: string }> {
  const path = join(bed.environment.HOME!, 'testKeyringAccess.jsonl');
  return existsSync(path)
    ? readFileSync(path, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { operation: Operation; store?: string })
    : [];
}

export function keyringContents(bed: TestBed): string {
  return readFileSync(join(bed.environment.HOME!, 'testCredentials.json'), 'utf8');
}
