import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  writeFileSync(join(root, 'output'), 'existing=value\n');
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
    env: { ...process.env, GITHUB_OUTPUT: join(root, 'output') },
  });
}

test('release runner exports the version returned by the installed semantic-release', () => {
  const result = run('export default async () => ({ nextRelease: { version: "1.2.3" } });');

  expect(result.status).toBe(0);
  expect(readFileSync(join(root, 'output'), 'utf8')).toBe(
    'existing=value\nnew_release_version=1.2.3\n',
  );
});

test('release runner leaves the version unset when no release is needed', () => {
  expect(run('export default async () => false;').status).toBe(0);
  expect(readFileSync(join(root, 'output'), 'utf8')).toBe('existing=value\n');
});

test('release runner fails without exporting a version when semantic-release fails', () => {
  const result = run('export default async () => { throw new Error("release failed"); };');

  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('release failed');
  expect(readFileSync(join(root, 'output'), 'utf8')).toBe('existing=value\n');
});
