import { mkdtempSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'vitest';

import { createOperations } from '../src/server/operations.js';

test('rotates an oversized local log through five archives without losing the new record', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'operationsRotation'));
  const operations = createOperations(directory, '');
  const file = join(directory, 'logs', 'web-app.log');

  try {
    writeFileSync(file, '', { mode: 0o600 });
    truncateSync(file, 10_485_761);

    for (const index of [1, 2, 3, 4, 5])
      writeFileSync(`${file}.${index}`, `archive${index}`, { mode: 0o600 });

    operations.log('error', 'Authorization: Bearer fixtureCredential');

    expect(statSync(`${file}.1`).size).toBe(10_485_761);

    for (const index of [2, 3, 4, 5])
      expect(readFileSync(`${file}.${index}`, 'utf8')).toBe(`archive${index - 1}`);

    const current = readFileSync(file, 'utf8');

    expect(current).toContain('[redacted]');
    expect(current).not.toContain('fixtureCredential');
    expect(JSON.parse(current)).toMatchObject({ level: 'error' });
  } finally {
    await operations.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
