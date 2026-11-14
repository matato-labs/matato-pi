import { execFileSync, spawnSync } from 'node:child_process';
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
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'commit.gpgsign', 'false');
  git('commit', '--allow-empty', '-qm', 'initial');
  git('tag', 'v1.2.3');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function git(...args: Array<string>) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

function run(moduleSource: string, args: Array<string> = []) {
  writeFileSync(join(root, 'node_modules/semantic-release/index.js'), moduleSource);
  return spawnSync(process.execPath, [join(root, 'semanticRelease.mjs'), ...args], {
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

const unusedSemanticRelease =
  'export default () => { throw new Error("CI must not use remote branch analysis"); };';

test.each([
  ['ci(runner): change routing', '1.2.4'],
  ['docs(release): explain publishing', '1.2.4'],
  ['fix(cli): repair startup', '1.2.4'],
  ['perf(api): reduce latency', '1.2.4'],
  ['feat(cli): add setup', '1.3.0'],
  ['feat(cli)!: replace setup', '2.0.0'],
  ['fix(cli): replace setup\n\nBREAKING CHANGE: migrate configuration', '2.0.0'],
])('CI versions %s as %s even from a detached successful SHA', (message, expected) => {
  git('commit', '--allow-empty', '-qm', message);
  git('checkout', '--detach', '-q');

  const result = run(unusedSemanticRelease, ['--ci']);

  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toBe(`${expected}\n`);
});

test('CI reuses an exact HEAD tag for status checks and draft resumption', () => {
  const result = run(unusedSemanticRelease, ['--ci']);

  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toBe('1.2.3\n');
});

test('a delayed successful SHA uses a fresh version without analyzing newer commits', () => {
  git('commit', '--allow-empty', '-qm', 'ci(runner): older success');
  const successful = git('rev-parse', 'HEAD');
  git('commit', '--allow-empty', '-qm', 'feat(cli)!: newer success');
  git('tag', 'v2.0.0');
  git('checkout', '--detach', '-q', successful);

  const result = run(unusedSemanticRelease, ['--ci']);

  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toBe('2.0.1\n');
});

test('CI never turns a Git failure into a patch version', () => {
  rmSync(join(root, '.git'), { recursive: true });

  const result = run(unusedSemanticRelease, ['--ci']);

  expect(result.status).not.toBe(0);
  expect(result.stdout).toBe('');
  expect(result.stderr).toContain('not a git repository');
});

test('CI never turns an analyzer failure into a patch version', () => {
  git('commit', '--allow-empty', '-qm', 'ci(runner): change routing');
  rmSync(join(root, 'node_modules/@semantic-release'));
  const analyzer = join(root, 'node_modules/@semantic-release/commit-analyzer');
  mkdirSync(analyzer, { recursive: true });
  writeFileSync(join(analyzer, 'package.json'), '{"type":"module","exports":"./index.js"}');
  writeFileSync(
    join(analyzer, 'index.js'),
    'export function analyzeCommits() { throw new Error("analyzer failed"); }',
  );

  const result = run(unusedSemanticRelease, ['--ci']);

  expect(result.status).not.toBe(0);
  expect(result.stdout).toBe('');
  expect(result.stderr).toContain('analyzer failed');
});
