import { execFileSync } from 'node:child_process';
import { chmod, cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function run(command, args, cwd, env = process.env) {
  execFileSync(command, args, { cwd, env, stdio: 'inherit' });
}

async function packageBackend() {
  if (process.platform !== 'linux' || !['x64', 'arm64'].includes(process.arch)) {
    throw new Error('Backend archives require a Linux x64 or arm64 host.');
  }
  if (Number(process.versions.node.split('.')[0]) < 22) {
    throw new Error('Backend archives require Node 22 or newer.');
  }

  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  if (!/^[0-9A-Za-z.+-]+$/.test(manifest.version)) {
    throw new Error('Package version is not safe for an archive filename.');
  }
  const temporary = await mkdtemp(join(tmpdir(), 'pi-bot-backend-'));
  const stage = join(temporary, 'pi-bot');

  try {
    await mkdir(join(stage, 'runtime'), { recursive: true });
    for (const directory of ['server', 'cli', 'ui', 'storage/migrations', 'piPackage']) {
      await cp(join(root, 'dist', directory), join(stage, 'dist', directory), { recursive: true });
    }
    await cp(process.execPath, join(stage, 'runtime/node'));
    await chmod(join(stage, 'runtime/node'), 0o755);
    delete manifest.scripts;
    manifest.main = 'dist/cli/main.js';
    await writeFile(join(stage, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    await cp(join(root, 'package-lock.json'), join(stage, 'package-lock.json'));
    run('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], stage);
    run('npm', ['rebuild', 'better-sqlite3'], stage, {
      ...process.env,
      npm_config_runtime: 'node',
      npm_config_target: process.versions.node,
      npm_config_arch: process.arch,
      npm_config_target_arch: process.arch,
      npm_config_disturl: 'https://nodejs.org/download/release',
      npm_config_nodedir: '',
    });
    run(
      join(stage, 'runtime/node'),
      [
        '--input-type=module',
        '-e',
        `
      import assert from 'node:assert/strict';
      import Database from 'better-sqlite3';
      const database = new Database(':memory:');
      assert.equal(database.prepare('SELECT 42 AS value').get().value, 42);
      database.close();
    `,
      ],
      stage,
    );
    await rm(join(stage, 'package-lock.json'));
    await writeFile(
      join(stage, 'pi-bot'),
      '#!/bin/sh\nset -eu\nbase=$(CDPATH= cd -- "$(dirname -- "$(readlink -f -- "$0")")" && pwd)\nexec "$base/runtime/node" "$base/dist/cli/main.js" "$@"\n',
      { mode: 0o755 },
    );
    await cp(join(root, 'scripts/installBackend.sh'), join(stage, 'install.sh'));
    await chmod(join(stage, 'install.sh'), 0o755);
    await mkdir(join(root, 'out/backend'), { recursive: true });
    const archive = join(
      root,
      'out/backend',
      `pi-bot-${manifest.version}-linux-${process.arch}.tar.gz`,
    );
    // Dereference npm's .bin links and repeated inodes so the installer can reject all links.
    run(
      'tar',
      ['--dereference', '--hard-dereference', '-czf', archive, '-C', temporary, 'pi-bot'],
      root,
    );
    await writeFile(
      `${archive}.sha256`,
      execFileSync('sha256sum', [basename(archive)], { cwd: dirname(archive), encoding: 'utf8' }),
    );
    console.log(`Backend archive: ${archive}`);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

await packageBackend();
