import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, test } from 'vitest';

const roots: Array<string> = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('CLI documents only backend and rejects removed commands and extra arguments', () => {
  const run = (args: Array<string>) =>
    spawnSync(process.execPath, ['--import', 'tsx', 'src/cli/main.ts', ...args], {
      encoding: 'utf8',
    });
  for (const args of [[], ['--help'], ['-h'], ['help']]) {
    const result = run(args);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Usage: pi-bot backend');
    expect(result.stdout).not.toContain('systemd');
  }
  for (const args of [['install'], ['status'], ['restart'], ['uninstall'], ['backend', 'extra']]) {
    const result = run(args);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Invalid command');
  }
});

test.skipIf(process.platform !== 'linux')(
  'installed launcher shares one runtime and defaults both modes to the same data location',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'pi-bot-launcher-'));
    roots.push(root);
    const app = join(root, 'app with spaces');
    mkdirSync(join(app, 'resources'), { recursive: true });
    const launcher = join(app, 'resources/launcher.sh');
    copyFileSync('src/cli/launcher.sh', launcher);
    writeFileSync(
      join(app, 'piBot'),
      '#!/bin/sh\nprintf "%s\\n" "${ELECTRON_RUN_AS_NODE:-desktop}" "$NODE_ENV" "$@"\n',
      { mode: 0o755 },
    );
    const bin = join(root, 'pi-bot');
    symlinkSync(launcher, bin);
    const run = (args: Array<string>, environment: NodeJS.ProcessEnv = {}) =>
      execFileSync('sh', [bin, ...args], {
        encoding: 'utf8',
        env: { ...process.env, NODE_ENV: '', ELECTRON_RUN_AS_NODE: '1', ...environment },
      })
        .trim()
        .split('\n');

    expect(run([])).toEqual(['desktop', 'PROD']);
    expect(run(['backend'])).toEqual([
      '1',
      'PROD',
      join(app, 'resources/app.asar/dist/cli/main.js'),
      'backend',
    ]);
    expect(run(['--help'], { NODE_ENV: 'TEST' })[1]).toBe('TEST');
    expect(run(['backend', 'two words']).at(-1)).toBe('two words');
  },
);
