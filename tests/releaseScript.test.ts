import { afterEach, beforeEach, expect, test } from 'vitest';

import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'release-script-'));
  for (const directory of ['scripts', 'public', 'bin', 'artifacts']) {
    mkdirSync(join(root, directory), { recursive: true });
  }
  for (const file of ['scripts/release.sh', 'scripts/matatoPi.desktop', 'public/favicon.ico']) {
    copyFileSync(file, join(root, file));
  }
  writeFileSync(join(root, 'package.json'), '{"version":"0.0.0"}\n');
  writeFileSync(join(root, 'commands'), '');
  for (const command of [
    'npm',
    'appimagetool',
    'gh',
    'uname',
    'node',
    'git',
    'sudo',
    'curl',
    'sha256sum',
  ]) {
    writeFileSync(join(root, 'bin', command), commandStub, { mode: 0o755 });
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

const commandStub = `#!/bin/bash
set -eu
name="\${0##*/}"
if [[ "$name" != uname && ( "$name" != git || "$*" == 'fetch origin --tags' ) ]]; then
  if [[ "$name" == appimagetool ]]; then
    echo appimagetool >> "$COMMAND_LOG"
  else
    printf '%s\\n' "$name $*" >> "$COMMAND_LOG"
  fi
fi
if [[ "$name $*" == "\${FAIL_COMMAND:-}" || "$name" == "\${FAIL_COMMAND:-}" ]]; then exit 42; fi
case "$name $*" in
  'uname -s') echo "$HOST_OS" ;;
  'uname -m') echo "$HOST_ARCH" ;;
  'git fetch origin --tags') ;;
  "git "*) exec "$REAL_GIT" "$@" ;;
  'node scripts/semanticRelease.mjs'|'node scripts/semanticRelease.mjs --ci') echo "\${NEXT_VERSION-1.2.3}" ;;
  'node -p '*) echo 45.2.3 ;;
  'curl '*)
    while [[ "$1" != -o ]]; do shift; done
    cp "$ROOT/bin/appimagetool" "$2" ;;
  'sha256sum --check') cat >/dev/null ;;
  'sha256sum') cat >/dev/null; printf '%064d -\\n' 0 ;;
  'gh api repos/electron/electron/releases/tags/'*) echo 123 ;;
  'npm run package')
    arch=x64
    [[ "$HOST_ARCH" == x86_64 ]] || arch=arm64
    app=out/matato-pi-linux-\${BUNDLE_ARCH:-$arch}
    mkdir -p "$app/resources"
    chmod 700 "$app"
    printf '#!/bin/sh\\nprintf "%%s\\\\n" "\${ELECTRON_RUN_AS_NODE:-desktop}" "$@"\\n' > "$app/matatoPi.bin"
    cp "$ROOT/launcher.sh" "$app/resources/launcher.sh"
    chmod +x "$app/matatoPi.bin" "$app/resources/launcher.sh"
    cp "$app/matatoPi.bin" "$app/chrome-sandbox"
    ln -s resources/launcher.sh "$app/matatoPi" ;;
  'appimagetool '*)
    [[ $(stat -c %a "$1") == 755 ]] || exit 43
    printf '%s\\n' "$ARCH" "$VERSION" > "$ROOT/image-environment"
    [[ "\${BAD_IMAGE:-}" != missing ]] || exit 0
    tar -czf "$2" -C "$1" .
    [[ "\${BAD_IMAGE:-}" == nonexecutable ]] || chmod +x "$2" ;;
  'gh api --paginate '*)
    commit=$("$REAL_GIT" rev-parse HEAD)
    jq -n --arg state "\${RELEASE_STATE:-missing}" --arg target "$commit" \\
      '[if $state != "missing" then {draft: ($state == "true"), tag_name: "v1.2.3", target_commitish: $target} else empty end]' ;;
  'gh release view '*" --json assets --jq .assets[].name")
    if [[ -n "\${BAD_ASSETS:-}" ]]; then echo unexpected.zip
    else echo "matato-pi-1.2.3-\${HOST_ARCH/arm64/aarch64}.AppImage"; fi ;;
esac
`;

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function run(args: Array<string>, env: Record<string, string> = {}) {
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
      HOST_ARCH: 'x86_64',
      GITHUB_ACTIONS: '',
      RUNNER_TEMP: root,
      HOME: root,
      REAL_GIT: spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim(),
      ...env,
    },
  });
}

function commands() {
  return readFileSync(join(root, 'commands'), 'utf8').trim().split('\n').filter(Boolean);
}

function artifact() {
  const file = join(root, 'artifacts/matato-pi-1.2.3-x86_64.AppImage');
  writeFileSync(file, 'image bytes', { mode: 0o755 });
  return file;
}

test.each(['x86_64', 'aarch64', 'arm64'])(
  'build packages a %s AppImage with desktop and backend entry points',
  (hostArch) => {
    const result = run(['build', '1.2.3'], { HOST_ARCH: hostArch });

    expect(result.status, result.stderr).toBe(0);
    const arch = hostArch === 'arm64' ? 'aarch64' : hostArch;
    const archive = join(root, `artifacts/matato-pi-1.2.3-${arch}.AppImage`);
    const app = join(root, 'extracted app with spaces');
    mkdirSync(app);
    expect(spawnSync('tar', ['--same-permissions', '-xzf', archive, '-C', app]).status).toBe(0);
    expect(statSync(app).mode & 0o777).toBe(0o755);
    expect(readFileSync(join(app, 'matatoPi.desktop'), 'utf8')).toContain(
      'Exec=matato-pi\nIcon=matatoPi\n',
    );
    expect(readFileSync(join(app, 'matatoPi.png'))).toEqual(readFileSync('public/favicon.ico'));
    expect(readFileSync(join(root, 'image-environment'), 'utf8')).toBe(`${arch}\n1.2.3\n`);
    const launch = (entry: string, args: Array<string>, display: string) =>
      spawnSync(join(app, entry), args, {
        encoding: 'utf8',
        env: { ...process.env, DISPLAY: display, WAYLAND_DISPLAY: '', ELECTRON_RUN_AS_NODE: '1' },
      });

    expect(launch('AppRun', [], ':test').stdout).toBe('desktop\n');
    expect(launch('AppRun', ['--tailscale'], ':test').stdout).toBe('desktop\n--tailscale\n');
    expect(launch('AppRun', ['backend', '--tailscale', 'two words'], '').stdout).toBe(
      `1\n${app}/resources/app.asar/dist/cli/main.js\nbackend\n--tailscale\ntwo words\n`,
    );
    expect(launch('matato-pi', ['--help'], '').stdout).toContain('--help\n');
    expect(launch('AppRun', [], '').status).toBe(1);
    expect(readFileSync(join(root, 'package.json'), 'utf8')).toBe('{"version":"0.0.0"}\n');
    expect(existsSync(join(root, 'out'))).toBe(false);
    expect(commands()).toEqual([
      'npm ci',
      'npm ci --ignore-scripts --prefix pi-package',
      'npm version 1.2.3 --no-git-tag-version --ignore-scripts --allow-same-version',
      'npm run package',
      'appimagetool',
    ]);
  },
);

test.each([
  ['x86_64', 'arm64'],
  ['aarch64', 'x64'],
  ['arm64', 'x64'],
])('build rejects a %s host with a %s bundle', (hostArch, bundleArch) => {
  const result = run(['build', '1.2.3'], { HOST_ARCH: hostArch, BUNDLE_ARCH: bundleArch });

  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Application bundle architecture does not match the host');
  expect(commands().at(-1)).toBe('npm run package');
  expect(readdirSync(join(root, 'artifacts'))).toEqual([]);
});

test.each(['npm ci', 'npm run package', 'appimagetool'])('build stops when %s fails', (command) => {
  expect(run(['build', '1.2.3'], { FAIL_COMMAND: command }).status).toBe(42);
  expect(commands().at(-1)).toBe(command);
  expect(existsSync(join(root, 'artifacts/matato-pi-1.2.3-x86_64.AppImage'))).toBe(false);
});

test.each(['missing', 'nonexecutable'])('build rejects %s output', (state) => {
  expect(run(['build', '1.2.3'], { BAD_IMAGE: state }).status).toBe(1);
  expect(existsSync(join(root, 'artifacts/matato-pi-1.2.3-x86_64.AppImage'))).toBe(false);
});

test.each([
  ['build', '../bad'],
  ['build', '01.2.3'],
  ['build', 'arch', '1.2.3'],
  ['build'],
  ['publish'],
  ['publish', '1.2.3', 'extra'],
  ['version', 'extra'],
  ['--help', 'extra'],
  ['invalid'],
])('rejects invalid arguments: %j', (...args) => {
  expect(run(args).status).not.toBe(0);
  expect(readFileSync(join(root, 'commands'), 'utf8')).toBe('');
});

test('publish creates a draft, uploads only the AppImage, verifies assets and publishes', () => {
  artifact();

  const result = run(['publish', '1.2.3']);

  expect(result.status, result.stderr).toBe(0);
  expect(commands()[1]).toMatch(
    /^gh release create v1.2.3 --draft --target [a-f0-9]+ --title v1.2.3 --generate-notes$/,
  );
  expect(commands().slice(2)).toEqual([
    'gh release upload v1.2.3 artifacts/matato-pi-1.2.3-x86_64.AppImage --clobber',
    'gh release view v1.2.3 --json assets --jq .assets[].name',
    'gh release edit v1.2.3 --draft=false',
  ]);
});

test('publish requires a valid source commit before creating a draft', () => {
  artifact();
  expect(spawnSync('git', ['update-ref', '-d', 'HEAD'], { cwd: root }).status).toBe(0);

  expect(run(['publish', '1.2.3']).status).not.toBe(0);
  expect(commands()).toEqual([]);
});

test('publish resumes an existing draft but refuses a published release', () => {
  artifact();
  expect(run(['publish', '1.2.3'], { RELEASE_STATE: 'true' }).status).toBe(0);
  expect(commands().some((command) => command.startsWith('gh release create'))).toBe(false);
  writeFileSync(join(root, 'commands'), '');
  expect(spawnSync('git', ['tag', 'v1.2.3'], { cwd: root }).status).toBe(0);
  expect(run(['publish', '1.2.3'], { RELEASE_STATE: 'false' }).status).not.toBe(0);
  expect(commands()).toHaveLength(1);
});

test.each(['missing', 'empty', 'symlink', 'nonexecutable'])(
  'publish rejects %s AppImages before contacting GitHub',
  (state) => {
    const file = artifact();
    if (state === 'missing') rmSync(file);
    if (state === 'empty') writeFileSync(file, '');
    if (state === 'nonexecutable') chmodSync(file, 0o644);
    if (state === 'symlink') {
      rmSync(file);
      symlinkSync(join(root, 'package.json'), file);
    }

    expect(run(['publish', '1.2.3']).status).not.toBe(0);
    expect(readFileSync(join(root, 'commands'), 'utf8')).toBe('');
  },
);

test('no arguments versions, builds and publishes the native AppImage', () => {
  const result = run([]);

  expect(result.status, result.stderr).toBe(0);
  expect(existsSync(join(root, 'artifacts/matato-pi-1.2.3-x86_64.AppImage'))).toBe(true);
  expect(commands().slice(0, 4)).toEqual([
    'gh auth status',
    'git fetch origin --tags',
    'npm ci',
    'node scripts/semanticRelease.mjs',
  ]);
  expect(commands()).toContain(
    'gh release upload v1.2.3 artifacts/matato-pi-1.2.3-x86_64.AppImage --clobber',
  );
  expect(commands().at(-1)).toBe('gh release edit v1.2.3 --draft=false');
});

test('single CI entry point selects a CI version and prepares tools before building', () => {
  const result = run([], { GITHUB_ACTIONS: 'true' });

  expect(result.status, result.stderr).toBe(0);
  expect(commands()).toContain('npm ci --ignore-scripts');
  expect(commands()).toContain('node scripts/semanticRelease.mjs --ci');
  expect(commands()).toContain('sudo apt-get update');
  expect(commands().some((call) => call.startsWith('sha256sum --check'))).toBe(true);
  expect(commands().at(-1)).toBe('gh release edit v1.2.3 --draft=false');
});

test('single CI entry point skips an exact-HEAD published release before setup or build', () => {
  expect(spawnSync('git', ['tag', 'v1.2.3'], { cwd: root }).status).toBe(0);
  const result = run([], { GITHUB_ACTIONS: 'true', RELEASE_STATE: 'false' });

  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain('already published');
  expect(commands().some((call) => /^(sudo|curl|appimagetool|gh release)/.test(call))).toBe(false);
  expect(existsSync(join(root, 'artifacts/matato-pi-1.2.3-x86_64.AppImage'))).toBe(false);
});

test('single entry point resumes an exact-HEAD draft instead of creating the newly selected version', () => {
  const result = run([], { NEXT_VERSION: '1.2.4', RELEASE_STATE: 'true' });

  expect(result.status, result.stderr).toBe(0);
  expect(commands().some((call) => call.startsWith('gh release create'))).toBe(false);
  expect(commands().at(-1)).toBe('gh release edit v1.2.3 --draft=false');
});

test.each(['sudo apt-get update', 'sha256sum --check'])(
  'single CI entry point stops before building when setup fails: %s',
  (command) => {
    expect(run([], { GITHUB_ACTIONS: 'true', FAIL_COMMAND: command }).status).not.toBe(0);
    expect(
      commands().some((call) => call === 'npm run package' || call.startsWith('gh release')),
    ).toBe(false);
  },
);

test.each([
  'gh auth status',
  'git fetch origin --tags',
  'npm ci',
  'node scripts/semanticRelease.mjs',
  'npm run package',
  'appimagetool',
])('no arguments stops before publication when %s fails', (command) => {
  expect(run([], { FAIL_COMMAND: command }).status).toBe(42);
  expect(commands().at(-1)).toBe(command);
  expect(commands().some((call) => call.startsWith('gh release'))).toBe(false);
});

test.each<Record<string, string>>([{ HOST_OS: 'Darwin' }, { HOST_ARCH: 'riscv64' }])(
  'no arguments rejects unsupported hosts before side effects: %j',
  (env) => {
    expect(run([], env).status).not.toBe(0);
    expect(readFileSync(join(root, 'commands'), 'utf8')).toBe('');
  },
);

test.each(['invalid', '', '1.2.3\nlogs'])(
  'no arguments rejects invalid computed version: %j',
  (version) => {
    expect(run([], { NEXT_VERSION: version }).status).toBe(1);
    expect(commands().at(-1)).toBe('node scripts/semanticRelease.mjs');
  },
);

test.each([false, true])(
  'version installs dependencies only when missing: installed=%j',
  (installed) => {
    if (installed) mkdirSync(join(root, 'node_modules/semantic-release'), { recursive: true });

    const result = run(['version']);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe('1.2.3\n');
    expect(commands()).toEqual([
      ...(installed ? [] : ['npm ci']),
      'node scripts/semanticRelease.mjs',
    ]);
  },
);

test('version stops immediately when dependency installation fails', () => {
  expect(run(['version'], { FAIL_COMMAND: 'npm ci' }).status).toBe(42);
  expect(commands()).toEqual(['npm ci']);
});

test('failed upload or unexpected remote assets never publishes the draft', () => {
  artifact();
  const upload = 'gh release upload v1.2.3 artifacts/matato-pi-1.2.3-x86_64.AppImage --clobber';
  expect(run(['publish', '1.2.3'], { FAIL_COMMAND: upload }).status).toBe(42);
  expect(commands().at(-1)).toBe(upload);
  expect(run(['publish', '1.2.3'], { BAD_ASSETS: '1' }).status).not.toBe(0);
  expect(commands()).not.toContain('gh release edit v1.2.3 --draft=false');
});
