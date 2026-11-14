import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, expect, test } from 'vitest';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'semantic-release-'));
  const modulePath = join(root, 'node_modules/semantic-release');
  mkdirSync(modulePath, { recursive: true });
  writeFileSync(join(modulePath, 'package.json'), '{"type":"module","exports":"./index.js"}');
  copyFileSync(resolve('scripts/semanticRelease.mjs'), join(root, 'semanticRelease.mjs'));
  symlinkSync(
    resolve('node_modules/@semantic-release'),
    join(root, 'node_modules/@semantic-release'),
  );
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function run(moduleSource: string) {
  writeFileSync(join(root, 'node_modules/semantic-release/index.js'), moduleSource);
  return spawnSync(process.execPath, [join(root, 'semanticRelease.mjs')], {
    cwd: root,
    encoding: 'utf8',
    timeout: 5_000,
  });
}

test('version runs semantic-release without publishing and prints only the next version', () => {
  const result = run(`
    import assert from 'node:assert/strict';
    export default async (options, streams) => {
      assert.equal(options.dryRun, true);
      assert.equal(options.ci, false);
      assert.deepEqual(options.plugins.map(([name]) => name), [
        '@semantic-release/commit-analyzer', '@semantic-release/release-notes-generator'
      ]);
      assert.equal(streams.stdout, process.stderr);
      streams.stdout.write('analysis logs\\n');
      return { nextRelease: { version: '1.2.3' } };
    };
  `);

  expect(result.status).toBe(0);
  expect(result.stdout).toBe('1.2.3\n');
  expect(result.stderr).toContain('analysis logs');
});

test('version fails explicitly when no release is needed', () => {
  const result = run('export default async () => false;');

  expect(result.status).toBe(1);
  expect(result.stdout).toBe('');
  expect(result.stderr).toContain('No release needed');
});

test('version propagates semantic-release errors without printing a version', () => {
  const result = run('export default async () => { throw new Error("release failed"); };');

  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('release failed');
  expect(result.stdout).toBe('');
});
