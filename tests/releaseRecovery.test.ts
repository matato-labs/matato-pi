import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { afterEach, expect, test } from 'vitest';

const script = resolve('scripts/recoverRelease.mjs');
const roots: Array<string> = [];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'pi-bot-recovery-'));
  roots.push(root);
  const git = (args: Array<string>) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  git(['init', '-b', 'main']);
  git([
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    'commit',
    '--allow-empty',
    '-m',
    'feat: example',
  ]);
  git(['tag', 'v1.2.3']);
  git(['remote', 'add', 'origin', root]);
  const files = [
    'out/backend/pi-bot-1.2.3-linux-x64.tar.gz',
    'out/backend/pi-bot-1.2.3-linux-x64.tar.gz.sha256',
    'out/backend/pi-bot-1.2.3-linux-arm64.tar.gz',
    'out/backend/pi-bot-1.2.3-linux-arm64.tar.gz.sha256',
    'scripts/installBackend.sh',
  ];
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), 'fixture');
  }
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const log = join(root, 'gh.log');
  writeFileSync(
    join(bin, 'gh'),
    `#!/bin/sh
printf '%s\\n' "$*" >> "$GH_LOG"
if [ "$2" = view ]; then exit "\${GH_VIEW_FAIL:-0}"; fi
`,
    { mode: 0o755 },
  );

  return {
    root,
    git,
    log,
    run: (args: Array<string> = [], environment: NodeJS.ProcessEnv = {}) =>
      spawnSync(process.execPath, [script, ...args], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          RELEASE_VERSION: '1.2.3',
          GH_LOG: log,
          ...environment,
        },
      }),
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('recovers an existing tag when initial publication never created its release', () => {
  const setup = fixture();
  expect(setup.run(['--verify']).status).toBe(0);
  expect(setup.run([], { GH_VIEW_FAIL: '1' }).status).toBe(0);
  const log = readFileSync(setup.log, 'utf8');
  expect(log).toContain('release create v1.2.3 --verify-tag --generate-notes --draft');
  expect(log).toContain('release upload v1.2.3');
  expect(log).toContain('pi-bot-1.2.3-linux-arm64.tar.gz.sha256 --clobber');
  expect(log).toContain('release edit v1.2.3 --draft=false');
  const tags = execFileSync('git', ['tag'], { cwd: setup.root, encoding: 'utf8' });
  expect(tags.trim()).toBe('v1.2.3');
});

test('retries asset upload to an existing release without creating another release', () => {
  const setup = fixture();
  expect(setup.run().status).toBe(0);
  const log = readFileSync(setup.log, 'utf8');
  expect(log).not.toContain('release create');
  expect(log).toContain('release upload');
  expect(log).toContain('release edit');
});

test('refuses recovery from a different commit or an invalid version', () => {
  const setup = fixture();
  setup.git([
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    'commit',
    '--allow-empty',
    '-m',
    'fix: later work',
  ]);
  const result = setup.run(['--verify']);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('does not match the checked-out commit');
  expect(setup.run(['--verify'], { RELEASE_VERSION: '1.2.3\ninjected=yes' }).status).not.toBe(0);
});
