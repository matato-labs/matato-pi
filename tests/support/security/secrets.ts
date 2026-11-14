import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import type { ExpectStatic } from 'vitest';

import type { Secret } from '../../../src/shared/apiTypes.ts';
import { httpResults, snapshot, submitPrompt } from '../bots/fixtures.ts';
import type { MockRequest } from '../pi/scenario.ts';
import type { TestBed } from '../testBed.ts';
import { expectDatabaseRedacted } from './storage.ts';

export function secretRequest(key: string, headers: Record<string, string> = {}): MockRequest {
  return { path: '/api/internal/secrets/get', method: 'POST', json: { key }, headers };
}

export function configureSecretReader(bed: TestBed, keys: Array<string>): void {
  bed.pi.configure({
    turns: Array.from({ length: 4 }, () => ({
      requests: keys.map((key) => secretRequest(key)),
      text: 'Secret lookup complete.',
    })),
  });
}

export function listSecrets(bed: TestBed) {
  return bed.json<{ configured: boolean; secrets: Array<Secret> }>('/api/ui/secrets');
}

export async function readFromPi(bed: TestBed, sessionId: string, expect: ExpectStatic, count = 1) {
  const previous = httpResults(bed, sessionId).length;
  await submitPrompt(bed, sessionId, 'Read the configured secrets without quoting their values.');
  await expect
    .poll(() => httpResults(bed, sessionId).length, { timeout: 5000, interval: 25 })
    .toBe(previous + count);
  await expect
    .poll(async () => (await snapshot(bed, sessionId)).view.status, {
      timeout: 5000,
      interval: 25,
    })
    .toBe('settled');
  return httpResults(bed, sessionId).slice(previous);
}

export async function expectRedactedSurfaces(
  bed: TestBed,
  sessionId: string,
  values: Array<string>,
  expect: ExpectStatic,
): Promise<void> {
  const surfaces = await Promise.all(
    [
      '/api/ui/secrets',
      '/api/ui/settings',
      '/api/ui/diagnostics',
      '/api/ui/agents',
      '/api/ui/sessions',
      `/api/ui/sessions/${sessionId}/snapshot`,
    ].map(async (path) => {
      const response = await bed.request(path);
      expect(response.status).toBe(200);
      return response.text();
    }),
  );
  // The Pi fixture's httpResults intentionally contain plaintext; inspect application logs only.
  const logs = readdirSync(bed.root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.log'))
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'));

  expect(logs.length).toBeGreaterThan(0);
  const output = [...surfaces, ...logs, bed.cli.stdout, bed.cli.stderr].join('\n');
  for (const value of values) expect(output).not.toContain(value);
  expectDatabaseRedacted(bed, values, expect);
}
