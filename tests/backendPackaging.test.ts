import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

const installer = resolve('scripts/installBackend.sh');
const temporary: Array<string> = [];
const supportedHost = process.platform === 'linux' && ['x64', 'arm64'].includes(process.arch);

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'pi-bot-packaging-test-'));
  temporary.push(root);
  const home = join(root, 'home');
  const bundle = join(root, 'source/pi-bot');
  mkdirSync(join(bundle, 'runtime'), { recursive: true });
  mkdirSync(join(bundle, 'dist/cli'), { recursive: true });
  mkdirSync(home);
  writeFileSync(join(bundle, 'pi-bot'), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
  writeFileSync(join(bundle, 'runtime/node'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(bundle, 'dist/cli/main.js'), '');
  const archive = join(root, 'bundle.tar.gz');
  const createArchive = () =>
    execFileSync('tar', ['-czf', archive, '-C', join(root, 'source'), 'pi-bot']);
  createArchive();

  return {
    root,
    home,
    bundle,
    archive,
    createArchive,
    install: () =>
      spawnSync('sh', [installer, archive], {
        env: { ...process.env, HOME: home },
        encoding: 'utf8',
      }),
  };
}

afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe.skipIf(!supportedHost || process.getuid?.() === 0)('backend archive installer', () => {
  it('installs without Node, preserves arguments and keeps the previous bundle and data', () => {
    const setup = fixture();
    expect(setup.install().status).toBe(0);
    const launcher = join(setup.home, '.local/bin/pi-bot');
    const previous = readlinkSync(launcher);
    const data = join(setup.home, '.local/share/pi-bot/user-data');
    writeFileSync(data, 'keep');
    expect(execFileSync(launcher, ['status', 'two words'], { encoding: 'utf8' })).toBe(
      'status\ntwo words\n',
    );
    expect(setup.install().status).toBe(0);
    expect(readlinkSync(launcher)).not.toBe(previous);
    expect(existsSync(previous)).toBe(true);
    expect(existsSync(data)).toBe(true);
  });

  const version: string = JSON.parse(readFileSync('package.json', 'utf8')).version;
  const builtArchive = resolve(`out/backend/pi-bot-${version}-linux-${process.arch}.tar.gz`);

  it.skipIf(!existsSync(builtArchive))(
    'installs the built archive and runs its real launcher',
    () => {
      const setup = fixture();
      cpSync(builtArchive, setup.archive);
      expect(setup.install().status).toBe(0);
      const launcher = join(setup.home, '.local/bin/pi-bot');
      expect(execFileSync(launcher, ['--help'], { encoding: 'utf8' })).toContain('Usage: pi-bot');
      const invalid = spawnSync(launcher, ['--help', 'two words'], { encoding: 'utf8' });
      expect(invalid.status).not.toBe(0);
      expect(invalid.stderr).toContain('Invalid command');
    },
    30_000,
  );

  it.skipIf(!existsSync(builtArchive))(
    'runs the distributed backend without a display and shuts down cleanly',
    async () => {
      const setup = fixture();
      cpSync(builtArchive, setup.archive);
      expect(setup.install().status).toBe(0);
      const launcher = join(setup.home, '.local/bin/pi-bot');
      const child = spawn(launcher, ['backend'], {
        env: {
          ...process.env,
          HOME: setup.home,
          PORT: '0',
          NODE_ENV: 'PROD',
          DISPLAY: '',
          WAYLAND_DISPLAY: '',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const closed = once(child, 'exit');
      let diagnostics = '';
      child.stderr.on('data', (chunk: Buffer) => {
        diagnostics += chunk.toString();
      });

      try {
        const url = await new Promise<string>((resolveUrl, reject) => {
          const timeout = setTimeout(
            () => reject(new Error(`Startup timed out: ${diagnostics}`)),
            15_000,
          );
          let output = '';
          child.stdout.on('data', (chunk: Buffer) => {
            output += chunk.toString();
            const match = output.match(/Pi Bot listening on (http:\/\/127\.0\.0\.1:\d+)/);
            if (match) {
              clearTimeout(timeout);
              resolveUrl(match[1]);
            }
          });
          child.once('exit', (code) => {
            clearTimeout(timeout);
            reject(new Error(`Backend exited ${code}: ${diagnostics}`));
          });
          child.once('error', (error) => {
            clearTimeout(timeout);
            reject(error);
          });
        });
        const response = await fetch(`${url}/api/ui/diagnostics`);
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ status: 'running', version });
        expect((await fetch(url)).status).toBe(200);
        expect(existsSync(join(setup.home, '.config/pi-bot/pi-bot.sqlite3'))).toBe(true);
        child.kill('SIGTERM');
        expect((await closed)[0]).toBe(0);
      } finally {
        if (child.exitCode === null) child.kill('SIGKILL');
        await closed;
      }
    },
    30_000,
  );

  it('refuses to replace an unrelated launcher', () => {
    const setup = fixture();
    mkdirSync(join(setup.home, '.local/bin'), { recursive: true });
    writeFileSync(join(setup.home, '.local/bin/pi-bot'), 'keep');
    expect(setup.install().stderr).toContain('Refusing to replace');
    expect(setup.install().status).not.toBe(0);
  });

  it('rejects links before extracting any payload', () => {
    const setup = fixture();
    symlinkSync(setup.home, join(setup.bundle, 'escape'));
    setup.createArchive();
    expect(setup.install().stderr).toContain('link or special file');
    expect(existsSync(join(setup.home, '.local/bin/pi-bot'))).toBe(false);
  });

  it('rejects parent paths and incomplete bundles', () => {
    const setup = fixture();
    execFileSync('tar', [
      '-czf',
      setup.archive,
      '--transform=s|pi-bot/|pi-bot/../|',
      '-C',
      join(setup.root, 'source'),
      'pi-bot',
    ]);
    expect(setup.install().status).not.toBe(0);
    rmSync(join(setup.bundle, 'runtime/node'));
    setup.createArchive();
    expect(setup.install().stderr).toContain('missing its runtime or CLI');
  });
});

it.skipIf(!supportedHost)('rejects an unsafe version before creating an archive', () => {
  const root = mkdtempSync(join(tmpdir(), 'pi-bot-packaging-test-'));
  temporary.push(root);
  mkdirSync(join(root, 'scripts'));
  cpSync('scripts/packageBackend.mjs', join(root, 'scripts/packageBackend.mjs'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '../unsafe' }));
  const result = spawnSync(process.execPath, [join(root, 'scripts/packageBackend.mjs')], {
    encoding: 'utf8',
  });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('not safe for an archive filename');
  expect(existsSync(join(root, 'out'))).toBe(false);
});
