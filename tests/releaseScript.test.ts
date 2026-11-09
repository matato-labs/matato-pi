import { afterEach, beforeEach, expect, test } from 'vitest';

import { spawnSync } from 'node:child_process';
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
  for (const directory of ['scripts', 'bin', 'artifacts']) {
    mkdirSync(join(root, directory), { recursive: true });
  }
  writeFileSync(
    join(root, 'scripts/release.sh'),
    readFileSync('scripts/release.sh', 'utf8').replaceAll('/etc/os-release', `${root}/os-release`),
  );
  copyFileSync(resolve('scripts/matatoPi.desktop'), join(root, 'scripts/matatoPi.desktop'));
  writeFileSync(join(root, 'package.json'), '{"version":"0.0.0"}\n');
  writeFileSync(join(root, 'commands'), '');
  for (const command of ['npm', 'makepkg', 'dpkg-deb', 'gh', 'uname']) {
    writeFileSync(
      join(root, 'bin', command),
      `#!/bin/bash
set -eu
name="\${0##*/}"
printf '%s\\n' "$name $*" >> "$COMMAND_LOG"
if [[ "$name $*" == "\${FAIL_COMMAND:-}" ]]; then exit 42; fi
case "$name $*" in
  'uname -s') echo "$HOST_OS" ;;
  'uname -m') echo x86_64 ;;
  'npm run package')
    if [[ "$HOST_OS" == Darwin ]]; then
      mkdir -p 'out/Matato Pi-darwin-x64/Matato Pi.app/Contents/MacOS'
      printf 'desktop runtime' > 'out/Matato Pi-darwin-x64/Matato Pi.app/Contents/MacOS/matatoPi'
    else
      app=out/matato-pi-linux-x64
      mkdir -p "$app/resources"
      printf '#!/bin/sh\\necho desktop\\n' > "$app/matatoPi.bin"
      cp "$ROOT/launcher.sh" "$app/resources/launcher.sh"
      chmod +x "$app/matatoPi.bin" "$app/resources/launcher.sh"
      cp "$app/matatoPi.bin" "$app/chrome-sandbox"
      ln -s resources/launcher.sh "$app/matatoPi"
    fi ;;
  'makepkg --nodeps --force')
    cp PKGBUILD "$ROOT/PKGBUILD"
    tar -czf matato-pi-1.2.3-1-x86_64.pkg.tar.zst -C root . ;;
  'dpkg-deb --root-owner-group --build '*)
    tar -czf "$4" -C "$3" . ;;
  'gh release view '*" --json isDraft --jq .isDraft")
    [[ "\${RELEASE_STATE:-missing}" != missing ]] || exit 1
    echo "$RELEASE_STATE" ;;
  'gh release view '*" --json assets --jq .assets[].name")
    if [[ -n "\${BAD_ASSETS:-}" ]]; then echo unexpected.zip
    else printf '%s\\n' matato-pi-1.2.3-{ubuntu.deb,arch.pkg.tar.zst,macos.zip}; fi ;;
esac
`,
      { mode: 0o755 },
    );
  }
  copyFileSync('src/cli/launcher.sh', join(root, 'launcher.sh'));
  expect(spawnSync('git', ['init', '-q', root]).status).toBe(0);
  expect(spawnSync('git', ['add', '.'], { cwd: root }).status).toBe(0);
  expect(
    spawnSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.com',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-qm',
        'fixture',
      ],
      { cwd: root },
    ).status,
  ).toBe(0);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function run(args: Array<string>, env: Record<string, string> = {}) {
  writeFileSync(join(root, 'os-release'), `ID=${env.DISTRO ?? 'arch'}\n`);
  return spawnSync('bash', [join(root, 'scripts/release.sh'), ...args], {
    cwd: tmpdir(),
    encoding: 'utf8',
    timeout: 10_000,
    env: {
      ...process.env,
      PATH: `${join(root, 'bin')}:${process.env.PATH}`,
      ROOT: root,
      COMMAND_LOG: join(root, 'commands'),
      HOST_OS: 'Linux',
      ...env,
    },
  });
}

function commands() {
  return readFileSync(join(root, 'commands'), 'utf8').trim().split('\n');
}

function artifacts() {
  for (const suffix of ['ubuntu.deb', 'arch.pkg.tar.zst', 'macos.zip']) {
    writeFileSync(join(root, `artifacts/matato-pi-1.2.3-${suffix}`), 'package bytes');
  }
}

test.each(['arch', 'ubuntu'])(
  'build %s packages the desktop runtime and application launcher',
  (platform) => {
    const result = run(['build', platform, '1.2.3'], { DISTRO: platform });

    expect(result.status, result.stderr).toBe(0);
    const suffix = platform === 'arch' ? 'arch.pkg.tar.zst' : 'ubuntu.deb';
    const archive = join(root, `artifacts/matato-pi-1.2.3-${suffix}`);
    const listing = spawnSync('tar', ['-tvzf', archive], { encoding: 'utf8' }).stdout;
    expect(listing).toContain('./usr/bin/matato-pi -> /usr/lib/matato-pi/matatoPi');
    expect(listing).toContain('./usr/lib/matato-pi/matatoPi -> resources/launcher.sh');
    expect(listing).toContain('./usr/lib/matato-pi/matatoPi.bin');
    expect(listing).toMatch(/-rwsr-xr-x .*chrome-sandbox/);
    expect(listing).toContain('./usr/share/applications/matatoPi.desktop');
    const desktop = spawnSync(
      'tar',
      ['-xOzf', archive, './usr/share/applications/matatoPi.desktop'],
      { encoding: 'utf8' },
    );
    expect(desktop.stdout).toContain('Exec=matato-pi\n');
    expect(desktop.stdout).toContain('Terminal=false\n');
    if (platform === 'ubuntu') {
      const control = spawnSync('tar', ['-xOzf', archive, './DEBIAN/control'], {
        encoding: 'utf8',
      });
      expect(control.stdout).toContain('Version: 1.2.3\nArchitecture: amd64\n');
    } else {
      expect(readFileSync(join(root, 'PKGBUILD'), 'utf8')).toContain("options=('!strip' '!debug')");
    }
    expect(readFileSync(join(root, 'package.json'), 'utf8')).toBe('{"version":"0.0.0"}\n');
    expect(existsSync(join(root, 'out'))).toBe(false);
    expect(commands().filter((command) => command.startsWith('npm '))).toEqual([
      'npm ci',
      'npm ci --ignore-scripts --prefix pi-package',
      'npm version 1.2.3 --no-git-tag-version --ignore-scripts --allow-same-version',
      'npm run package',
    ]);
  },
);

test('build macos produces one zip with the application bundle', () => {
  const result = run(['build', 'macos', '1.2.3'], { HOST_OS: 'Darwin' });

  expect(result.status, result.stderr).toBe(0);
  const listing = spawnSync('unzip', ['-Z1', join(root, 'artifacts/matato-pi-1.2.3-macos.zip')], {
    encoding: 'utf8',
  });
  expect(listing.stdout).toContain('Matato Pi.app/Contents/MacOS/matatoPi');
});

test.each(['npm ci', 'npm run package', 'makepkg --nodeps --force'])(
  'build stops when %s fails',
  (command) => {
    expect(run(['build', 'arch', '1.2.3'], { FAIL_COMMAND: command }).status).toBe(42);
    expect(commands().at(-1)).toBe(command);
    expect(existsSync(join(root, 'artifacts/matato-pi-1.2.3-arch.pkg.tar.zst'))).toBe(false);
  },
);

test.each([
  ['build', 'ubuntu', '1.2.3'],
  ['build', 'macos', '1.2.3'],
  ['build', 'windows', '1.2.3'],
  ['build', 'arch', '../bad'],
  ['build', 'arch', '01.2.3'],
  ['build'],
  ['publish'],
  ['publish', '1.2.3', 'extra'],
  ['invalid'],
])('rejects invalid arguments or host: %j', (...args) => {
  expect(run(args).status).not.toBe(0);
  expect(
    commands().some((command) => command.startsWith('npm ') || command.startsWith('gh ')),
  ).toBe(false);
});

test('publish creates a draft, uploads exactly three packages, verifies assets and publishes', () => {
  artifacts();

  const result = run(['publish', '1.2.3']);

  expect(result.status, result.stderr).toBe(0);
  expect(commands()[1]).toMatch(
    /^gh release create v1.2.3 --draft --target [a-f0-9]+ --title v1.2.3 --generate-notes$/,
  );
  expect(commands().slice(2)).toEqual([
    'gh release upload v1.2.3 artifacts/matato-pi-1.2.3-ubuntu.deb artifacts/matato-pi-1.2.3-arch.pkg.tar.zst artifacts/matato-pi-1.2.3-macos.zip --clobber',
    'gh release view v1.2.3 --json assets --jq .assets[].name',
    'gh release edit v1.2.3 --draft=false',
  ]);
});

test('publish requires a valid source commit before creating a draft', () => {
  artifacts();
  expect(spawnSync('git', ['update-ref', '-d', 'HEAD'], { cwd: root }).status).toBe(0);

  expect(run(['publish', '1.2.3']).status).not.toBe(0);
  expect(commands()).toEqual(['gh release view v1.2.3 --json isDraft --jq .isDraft']);
});

test('publish resumes an existing draft but refuses a published release', () => {
  artifacts();
  expect(run(['publish', '1.2.3'], { RELEASE_STATE: 'true' }).status).toBe(0);
  expect(commands().some((command) => command.startsWith('gh release create'))).toBe(false);
  writeFileSync(join(root, 'commands'), '');
  expect(run(['publish', '1.2.3'], { RELEASE_STATE: 'false' }).status).not.toBe(0);
  expect(commands()).toHaveLength(1);
});

test.each(['missing', 'empty', 'extra'])(
  'publish rejects %s packages before contacting GitHub',
  (state) => {
    artifacts();
    const file = join(root, 'artifacts/matato-pi-1.2.3-macos.zip');
    if (state === 'missing') rmSync(file);
    if (state === 'empty') writeFileSync(file, '');
    if (state === 'extra')
      writeFileSync(join(root, 'artifacts/matato-pi-1.2.3-extra.zip'), 'extra');

    expect(run(['publish', '1.2.3']).status).not.toBe(0);
    expect(readFileSync(join(root, 'commands'), 'utf8')).toBe('');
  },
);

test('failed upload or unexpected remote assets never publishes the draft', () => {
  artifacts();
  const upload =
    'gh release upload v1.2.3 artifacts/matato-pi-1.2.3-ubuntu.deb artifacts/matato-pi-1.2.3-arch.pkg.tar.zst artifacts/matato-pi-1.2.3-macos.zip --clobber';
  expect(run(['publish', '1.2.3'], { FAIL_COMMAND: upload }).status).toBe(42);
  expect(commands().at(-1)).toBe(upload);
  expect(run(['publish', '1.2.3'], { BAD_ASSETS: '1' }).status).not.toBe(0);
  expect(commands()).not.toContain('gh release edit v1.2.3 --draft=false');
});
