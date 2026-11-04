import { afterEach, beforeEach, expect, test } from 'vitest';

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'release-script-'));
  for (const directory of ['scripts', 'bin', 'artifacts', 'out/make']) {
    mkdirSync(join(root, directory), { recursive: true });
  }
  copyFileSync(resolve('scripts/release.sh'), join(root, 'scripts/release.sh'));
  writeFileSync(join(root, 'commands'), '');
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ name: 'pi-bot', productName: 'Pi Bot', version: '0.2.0' }),
  );
  for (const command of ['npm', 'npx', 'node', 'sudo', 'gh']) {
    writeFileSync(
      join(root, 'bin', command),
      [
        '#!/bin/bash',
        'name="${0##*/}"',
        'set -eu',
        'if [[ "$name" == node ]]; then',
        '  printf \'%s\\tnode\\n\' "$PWD" >> "$COMMAND_LOG"',
        '  exec "$REAL_NODE" "$@"',
        'fi',
        'printf \'%s\\t%s\\n\' "$PWD" "$name $*" >> "$COMMAND_LOG"',
        'if [[ "$name $*" == "${FAIL_COMMAND:-}" ]]; then exit 42; fi',
        'if [[ "$name $*" == "npx --no-install asar extract "* ]]; then',
        '  mkdir -p "$5"; cp -R "$FIXTURE_SOURCE/dist" "$5/"',
        'fi',
        'if [[ "$name $*" == "npm ci" ]]; then test ! -d dist; fi',
        'if [[ "$name $*" == "npx --no-install electron-forge make" ]]; then',
        '  test -f dist/server/main.js; test ! -f compiled-app.tar.gz',
        'fi',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
  }
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function run(
  mode: string,
  version = '',
  options: { failCommand?: string; runnerOs?: string; channel?: string; ref?: string } = {},
) {
  return spawnSync('bash', [join(root, 'scripts/release.sh'), mode], {
    cwd: tmpdir(),
    encoding: 'utf8',
    timeout: 5_000,
    env: {
      ...process.env,
      PATH: `${join(root, 'bin')}:${process.env.PATH}`,
      COMMAND_LOG: join(root, 'commands'),
      RELEASE_VERSION: version,
      RELEASE_CHANNEL: options.channel ?? 'stable',
      RELEASE_REF: options.ref ?? 'abc123',
      RUNNER_OS: options.runnerOs ?? 'Linux',
      REAL_NODE: process.execPath,
      FIXTURE_SOURCE: join(root, 'fixture-source'),
      FAIL_COMMAND: options.failCommand ?? '',
    },
  });
}

function commands(cwd = root) {
  const lines = readFileSync(join(root, 'commands'), 'utf8').trim();
  return lines ? lines.split('\n').map((line) => line.replace(`${cwd}\t`, '')) : [];
}

function compiledSource() {
  const source = join(root, 'fixture-source');
  mkdirSync(join(source, 'dist/piPackage'), { recursive: true });
  mkdirSync(join(source, 'dist/server'));
  writeFileSync(join(source, 'dist/piPackage/package.json'), '{"version":"0.0.0"}');
  writeFileSync(join(source, 'dist/server/main.js'), 'compiled application\n');
  return source;
}

function compiledArchive() {
  expect(
    spawnSync('tar', ['-czf', join(root, 'compiled-app.tar.gz'), '-C', compiledSource(), 'dist'])
      .status,
  ).toBe(0);
}

function applicationZip(name = 'application.zip', asarCount = 1) {
  const source = join(root, 'zip-source');
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, 'unrelated.txt'), 'not an asar');
  for (let index = 0; index < asarCount; index++) {
    const resources = join(source, index === 0 ? 'Pi Bot' : `Other App ${index}`, 'resources');
    mkdirSync(resources, { recursive: true });
    writeFileSync(join(resources, 'app.asar'), 'asar');
  }
  expect(spawnSync('zip', ['-qr', join(root, 'out/make', name), '.'], { cwd: source }).status).toBe(
    0,
  );
}

test('extract creates a real archive containing the compiled dist files', () => {
  compiledSource();
  applicationZip();

  expect(run('extract').status).toBe(0);
  expect(commands()).toEqual([
    'npx --no-install asar extract ci-application/Pi Bot/resources/app.asar ci-source',
  ]);
  const archive = join(root, 'compiled-app.tar.gz');
  const listing = spawnSync('tar', ['-tzf', archive], { encoding: 'utf8' });
  expect(listing.status).toBe(0);
  expect(listing.stdout.trim().split('\n').sort()).toEqual([
    'dist/',
    'dist/piPackage/',
    'dist/piPackage/package.json',
    'dist/server/',
    'dist/server/main.js',
  ]);
  expect(
    spawnSync('tar', ['-xOzf', archive, 'dist/server/main.js'], { encoding: 'utf8' }).stdout,
  ).toBe('compiled application\n');
});

test.each([0, 2])('extract rejects %i input zip files', (count) => {
  for (let index = 0; index < count; index++) applicationZip(`${index}.zip`);

  expect(run('extract').status).not.toBe(0);
  expect(commands()).toEqual([]);
  expect(existsSync(join(root, 'compiled-app.tar.gz'))).toBe(false);
});

test.each([0, 2])('extract rejects an application with %i app.asar files', (count) => {
  applicationZip('application.zip', count);

  expect(run('extract').status).not.toBe(0);
  expect(commands()).toEqual([]);
  expect(existsSync(join(root, 'compiled-app.tar.gz'))).toBe(false);
});

function packageCommands(runnerOs: string) {
  return [
    ...(runnerOs === 'Linux'
      ? ['sudo apt-get update', 'sudo apt-get install -y fakeroot dpkg']
      : []),
    'npm ci',
    'npm version 1.2.3 --no-git-tag-version --ignore-scripts --allow-same-version',
    'node',
    'npx --no-install electron-forge make',
  ];
}

test.each(['Linux', 'macOS'])('package reuses compiled files in order on %s', (runnerOs) => {
  compiledArchive();

  expect(run('package', '1.2.3', { runnerOs }).status).toBe(0);
  expect(commands()).toEqual(packageCommands(runnerOs));
  expect(JSON.parse(readFileSync(join(root, 'dist/piPackage/package.json'), 'utf8'))).toEqual({
    version: '1.2.3',
  });
  expect(readFileSync(join(root, 'dist/server/main.js'), 'utf8')).toBe('compiled application\n');
  expect(existsSync(join(root, 'compiled-app.tar.gz'))).toBe(false);
});

test.each(
  ['Linux', 'macOS'].flatMap((runnerOs) =>
    ['npm ci', 'npx --no-install electron-forge make'].map((command) => ({ runnerOs, command })),
  ),
)('package stops after failed $command on $runnerOs', ({ runnerOs, command }) => {
  compiledArchive();

  expect(run('package', '1.2.3', { failCommand: command, runnerOs }).status).toBe(42);
  const expected = packageCommands(runnerOs);
  expect(commands()).toEqual(expected.slice(0, expected.indexOf(command) + 1));
  expect(existsSync(join(root, 'compiled-app.tar.gz'))).toBe(command === 'npm ci');
});

test.each([
  { version: '', runnerOs: 'Linux', missing: 'RELEASE_VERSION' },
  { version: '1.2.3', runnerOs: '', missing: 'RUNNER_OS' },
])('package requires $missing before running commands', ({ version, runnerOs, missing }) => {
  const result = run('package', version, { runnerOs });

  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain(`${missing} is required`);
  expect(commands()).toEqual([]);
});

function artifacts() {
  const files = [
    { path: 'artifacts/linux arm64/package arm64.deb', content: 'fake deb\n' },
    { path: 'artifacts/linux-x64/package.zip', content: 'fake zip\n' },
  ];
  for (const file of files) {
    mkdirSync(join(root, file.path, '..'), { recursive: true });
    writeFileSync(join(root, file.path), file.content);
  }
  writeFileSync(join(root, 'artifacts/ignored.txt'), 'not a package');
  return files;
}

test('publish normalizes asset names and uploads correct checksums before publishing stable as latest', () => {
  const files = artifacts();
  writeFileSync(join(root, 'SHA256SUMS'), 'stale checksum\n');

  expect(run('publish', '1.2.3').status).toBe(0);

  const calls = commands();
  expect(calls).toEqual([
    'gh release create v1.2.3 --draft --generate-notes --target abc123 --title v1.2.3',
    'gh release upload v1.2.3 release-assets/package.arm64.deb release-assets/package.zip SHA256SUMS',
    'gh release edit v1.2.3 --draft=false --latest=true',
  ]);
  const expectedChecksums = files.map((file) => {
    const hash = createHash('sha256').update(file.content).digest('hex');
    return `${hash}  ${file.path.split('/').at(-1)?.replaceAll(' ', '.')}`;
  });
  expect(readFileSync(join(root, 'SHA256SUMS'), 'utf8').trim().split('\n').sort()).toEqual(
    expectedChecksums.sort(),
  );
  expect(
    spawnSync('sha256sum', ['-c', '../SHA256SUMS'], { cwd: join(root, 'release-assets') }).status,
  ).toBe(0);
});

test.each([
  'gh release create v1.2.3 --draft --generate-notes --target abc123 --title v1.2.3',
  'gh release upload v1.2.3 release-assets/package.arm64.deb release-assets/package.zip SHA256SUMS',
])('failed command never publishes the draft: %s', (failed) => {
  artifacts();

  expect(run('publish', '1.2.3', { failCommand: failed }).status).toBe(42);
  expect(commands().at(-1)).toBe(failed);
  expect(commands().some((command) => command.startsWith('gh release edit'))).toBe(false);
});

test('publish rejects a missing version before uploading', () => {
  artifacts();
  const result = run('publish');

  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('RELEASE_VERSION is required');
  expect(commands()).toEqual([]);
});

test('publish rejects an artifact directory without packages', () => {
  writeFileSync(join(root, 'artifacts/ignored.txt'), 'not a package');

  expect(run('publish', '1.2.3').status).not.toBe(0);
  expect(commands()).toEqual([]);
});

test.each(['', 'invalid', 'build', 'pi-tools'])('rejects unsupported mode %j', (mode) => {
  const result = run(mode);

  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Usage: bash scripts/release.sh {extract|package|publish}');
  expect(commands()).toEqual([]);
});

test('nightly packaging sets the installed package identity and both versions', () => {
  compiledArchive();
  const version = '0.2.0-nightly.20261105.123.1';

  expect(run('package', version, { runnerOs: 'macOS', channel: 'nightly' }).status).toBe(0);
  expect(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))).toEqual({
    name: 'pi-bot-nightly',
    productName: 'Pi Bot Nightly',
    version,
  });
  expect(JSON.parse(readFileSync(join(root, 'dist/piPackage/package.json'), 'utf8')).version).toBe(
    version,
  );
});

test('nightly publication is a prerelease and never becomes latest', () => {
  artifacts();
  const version = '0.2.0-nightly.20261105.123.1';

  expect(run('publish', version, { channel: 'nightly' }).status).toBe(0);
  expect(commands()[0]).toBe(
    `gh release create v${version} --draft --generate-notes --target abc123 --title v${version} --prerelease`,
  );
  expect(commands().at(-1)).toBe(`gh release edit v${version} --draft=false --latest=false`);
});

test.each([
  ['stable', '0.2.0-nightly.20261105.123.1'],
  ['nightly', '0.2.0'],
  ['beta', '0.2.0'],
  ['stable', '01.2.3'],
  ['stable', '--help'],
])('rejects invalid channel/version %s %s before commands', (channel, version) => {
  expect(run('package', version, { channel }).status).not.toBe(0);
  expect(commands()).toEqual([]);
});

test('publish requires the source commit before any upload', () => {
  expect(run('publish', '1.2.3', { ref: '' }).status).not.toBe(0);
  expect(commands()).toEqual([]);
});

test('publish rejects colliding normalized filenames before creating a release', () => {
  artifacts();
  writeFileSync(join(root, 'artifacts/package.arm64.deb'), 'collision');

  expect(run('publish', '1.2.3').status).not.toBe(0);
  expect(commands()).toEqual([]);
});
