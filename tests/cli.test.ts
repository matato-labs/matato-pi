import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  mkdtempSync,
  realpathSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, test } from 'vitest';

const roots: Array<string> = [];
const { hooks, packagerConfig } = createRequire(import.meta.url)('../forge.config.cjs') as {
  packagerConfig: { ignore: Array<RegExp> };
  hooks: {
    postPackage: (
      config: null,
      options: { platform: string; outputPaths: Array<string> },
    ) => Promise<void>;
  };
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('desktop packaging excludes design artifacts without excluding the runtime', () => {
  expect(
    packagerConfig.ignore.some((rule) => rule.test('/.impeccable/surfaces/workspace.md')),
  ).toBe(true);
  expect(packagerConfig.ignore.some((rule) => rule.test('/dist/ui/index.html'))).toBe(false);
});

test('CLI documents Tailscale mode and rejects removed commands and extra arguments', () => {
  const run = (args: Array<string>) =>
    spawnSync(process.execPath, ['--import', 'tsx', 'src/cli/main.ts', ...args], {
      encoding: 'utf8',
    });
  for (const args of [[], ['--help'], ['-h'], ['help']]) {
    const result = run(args);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Usage: matato-pi backend [--tailscale]');
    expect(result.stdout).toContain('Tailscale Serve');
    expect(result.stdout).toContain('backend service <install|status|uninstall>');
    expect(result.stdout).not.toContain('systemd');
  }
  for (const args of [
    ['install'],
    ['status'],
    ['restart'],
    ['uninstall'],
    ['backend', 'extra'],
    ['backend', '--tailscale', '--tailscale'],
    ['backend', '--help', '--tailscale'],
    ['backend', 'service'],
    ['backend', 'service', 'install', '--tailscale'],
  ]) {
    const result = run(args);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Invalid command');
  }
});

test.skipIf(process.platform !== 'linux')(
  'CLI manages a login service without starting the backend itself',
  () => {
    const home = mkdtempSync(join(tmpdir(), 'matato-pi-service-cli-'));
    roots.push(home);
    writeFileSync(join(home, 'systemctl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const run = (action: string) =>
      spawnSync(
        process.execPath,
        ['--import', 'tsx', 'src/cli/main.ts', 'backend', 'service', action],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            HOME: home,
            PATH: home,
            PORT: '4567',
            MATATO_PI_EXTERNAL_ORIGIN: 'https://pi.example',
            MATATO_PI_SECRETS_KEY: undefined,
          },
        },
      );
    const file = join(home, '.config/systemd/user/matato-pi-backend.service');

    expect(run('install').status).toBe(0);
    expect(readFileSync(file, 'utf8')).toContain('Environment="PORT=4567"');
    expect(readFileSync(file, 'utf8')).toContain('MATATO_PI_EXTERNAL_ORIGIN=https://pi.example');
    expect(existsSync(join(home, '.config/matato-pi'))).toBe(false);
    expect(run('status').stdout).toContain('service is active');
    const invalid = run('restart');
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain('install, status, or uninstall');
    expect(run('uninstall').status).toBe(0);
    expect(existsSync(file)).toBe(false);
  },
);

test.skipIf(process.platform === 'win32').each(['linux', 'darwin'])(
  '%s launcher shares one runtime and defaults both modes to the same data location',
  async (platform) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'matato-pi-launcher-')));
    roots.push(root);
    const app = join(root, 'app with spaces');
    const resources = join(app, platform === 'darwin' ? 'Contents/Resources' : 'resources');
    const runtime = join(app, platform === 'darwin' ? 'Contents/MacOS/matatoPi' : 'matatoPi.bin');
    mkdirSync(resources, { recursive: true });
    mkdirSync(join(runtime, '..'), { recursive: true });
    const launcher = join(resources, 'launcher.sh');
    copyFileSync('src/cli/launcher.sh', launcher);
    writeFileSync(
      platform === 'linux' ? join(app, 'matatoPi') : runtime,
      '#!/bin/sh\nprintf "%s\\n" "${ELECTRON_RUN_AS_NODE:-desktop}" "$NODE_ENV" "$@"\n',
      { mode: 0o755 },
    );
    await hooks.postPackage(null, { platform, outputPaths: [app] });
    if (platform === 'linux') {
      expect(readlinkSync(join(app, 'matatoPi'))).toBe('resources/launcher.sh');
      expect(execFileSync(join(app, 'matatoPi'), ['backend'], { encoding: 'utf8' })).toContain(
        join(resources, 'app.asar/dist/cli/main.js'),
      );
    }
    const bin = join(root, 'matato-pi');
    symlinkSync(launcher, join(root, 'launcher-link'));
    symlinkSync('launcher-link', bin);
    const run = (args: Array<string>, environment: NodeJS.ProcessEnv = {}) =>
      execFileSync('sh', [bin, ...args], {
        encoding: 'utf8',
        env: {
          ...process.env,
          DISPLAY: ':test',
          NODE_ENV: '',
          ELECTRON_RUN_AS_NODE: '1',
          ...environment,
        },
      })
        .trim()
        .split('\n');

    expect(run([])).toEqual(['desktop', 'PROD']);
    expect(run(['--tailscale'])).toEqual(['desktop', 'PROD', '--tailscale']);
    expect(run(['backend'], { DISPLAY: '', WAYLAND_DISPLAY: '' })).toEqual([
      '1',
      'PROD',
      join(resources, 'app.asar/dist/cli/main.js'),
      'backend',
    ]);
    expect(run(['backend', '--tailscale'], { DISPLAY: '', WAYLAND_DISPLAY: '' })).toEqual([
      '1',
      'PROD',
      join(resources, 'app.asar/dist/cli/main.js'),
      'backend',
      '--tailscale',
    ]);
    expect(run([], { DISPLAY: '', WAYLAND_DISPLAY: 'wayland-1' })).toEqual(['desktop', 'PROD']);
    if (process.platform === 'linux') {
      const result = spawnSync('sh', [bin], {
        encoding: 'utf8',
        env: { ...process.env, DISPLAY: '', WAYLAND_DISPLAY: '' },
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Run matatoPi backend');
      expect(result.stdout).toBe('');
    }
    expect(run(['--help'], { NODE_ENV: 'TEST' })[1]).toBe('TEST');
    expect(run(['backend', 'two words']).at(-1)).toBe('two words');
    expect(execFileSync('sh', [launcher, '--help'], { encoding: 'utf8' })).toContain(
      join(resources, 'app.asar/dist/cli/main.js'),
    );
  },
);
