import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, expect, test } from 'vitest';

let root: string;
let head: string;

function git(...args: Array<string>) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'prepare-release-'));
  mkdirSync(join(root, 'bin'));
  copyFileSync(resolve('scripts/prepareRelease.mjs'), join(root, 'prepareRelease.mjs'));
  writeFileSync(join(root, 'package.json'), '{"version":"0.2.0"}');
  writeFileSync(join(root, 'output'), '');
  writeFileSync(join(root, 'commands'), '');
  writeFileSync(
    join(root, 'bin/gh'),
    `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(process.env.COMMAND_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');
process.stdout.write(process.env.FIXTURE_RUNS);
`,
    { mode: 0o755 },
  );
  git('init', '--initial-branch=main');
  git('config', 'user.name', 'Release Test');
  git('config', 'user.email', 'release@example.test');
  git('add', 'package.json');
  git('commit', '-m', 'feat(app): initial fixture');
  head = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/main', head);
  git('tag', 'v0.1.0');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(
  options: {
    channel?: string;
    version?: string;
    ref?: string;
    runs?: Array<{ headSha: string }>;
  } = {},
) {
  return spawnSync(process.execPath, [join(root, 'prepareRelease.mjs')], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10_000,
    env: {
      ...process.env,
      PATH: `${join(root, 'bin')}:${process.env.PATH}`,
      GITHUB_REPOSITORY: 'owner/repo',
      GITHUB_OUTPUT: join(root, 'output'),
      RELEASE_CHANNEL: options.channel ?? 'stable',
      RELEASE_VERSION: options.version ?? '0.2.0',
      RELEASE_REF: options.ref ?? '',
      FIXTURE_RUNS: JSON.stringify(options.runs ?? [{ headSha: head }]),
      COMMAND_LOG: join(root, 'commands'),
    },
  });
}

function output() {
  return readFileSync(join(root, 'output'), 'utf8');
}

test('stable selects a passing main commit without publishing or creating tags', () => {
  expect(run().status).toBe(0);
  expect(output()).toBe(`skip=false\nref=${head}\nversion=0.2.0\ntag=v0.2.0\nchannel=stable\n`);
  expect(git('tag', '--list')).toBe('v0.1.0');
  const commands: Array<Array<string>> = readFileSync(join(root, 'commands'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  expect(commands).toEqual([
    [
      'run',
      'list',
      '--repo',
      'owner/repo',
      '--workflow',
      'typescript.yml',
      '--branch',
      'main',
      '--event',
      'push',
      '--status',
      'success',
      '--commit',
      head,
      '--limit',
      '1',
      '--json',
      'headSha',
    ],
  ]);
});

test('stable can select a previously tested commit on main', () => {
  const previous = head;
  writeFileSync(join(root, 'package.json'), '{"version":"0.3.0"}');
  git('commit', '-am', 'feat(app): next fixture');
  git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));

  expect(run({ ref: previous }).status).toBe(0);
  expect(output()).toContain(`ref=${previous}\n`);
});

test('commit prereleases keep the source package version without changing the repository', () => {
  const before = readFileSync(join(root, 'package.json'), 'utf8');

  expect(run({ channel: 'prerelease', ref: head, version: '999.0.0' }).status).toBe(0);
  expect(output()).toBe(
    `skip=false\nref=${head}\nversion=0.2.0\ntag=build-${head}\nchannel=prerelease\n`,
  );
  expect(readFileSync(join(root, 'package.json'), 'utf8')).toBe(before);
  expect(git('tag', '--list')).toBe('v0.1.0');
});

test('a completed prerelease is skipped on a CI rerun', () => {
  git('tag', `build-${head}`);

  expect(run({ channel: 'prerelease' }).status).toBe(0);
  expect(output()).toBe('skip=true\n');
});

test.each(['stable', 'prerelease'])('%s refuses a main commit without passing CI', (channel) => {
  expect(run({ channel, runs: [] }).status).not.toBe(0);
  expect(output()).toBe('');
});

test('stable refuses a tested commit outside main', () => {
  git('checkout', '-b', 'unmerged');
  writeFileSync(join(root, 'unmerged'), 'not released');
  git('add', 'unmerged');
  git('commit', '-m', 'feat(app): unmerged');
  const ref = git('rev-parse', 'HEAD');

  expect(run({ ref, runs: [{ headSha: ref }] }).status).not.toBe(0);
  expect(output()).toBe('');
});

test.each(['0.1.0', '0.0.9', '01.2.3', '0.2.0-beta.1', '--help', ''])(
  'stable refuses invalid, reused, or older version %j',
  (version) => {
    expect(run({ version }).status).not.toBe(0);
    expect(output()).toBe('');
  },
);

test('each completed main commit gets its own prerelease even after main advances', () => {
  const previous = head;
  writeFileSync(join(root, 'package.json'), '{"version":"0.3.0"}');
  git('commit', '-am', 'feat(app): advance main');
  git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));

  expect(run({ channel: 'prerelease', ref: previous }).status).toBe(0);
  expect(output()).toContain(`version=0.2.0\ntag=build-${previous}\n`);
});

test('invalid channels and option-like source inputs cannot start a release', () => {
  expect(run({ channel: 'beta' }).status).not.toBe(0);
  expect(run({ ref: '--help' }).status).not.toBe(0);
  expect(output()).toBe('');
});
