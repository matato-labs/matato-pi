import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, expect, test } from 'vitest';

const roots: Array<string> = [];
const guard = pathToFileURL(join(process.cwd(), 'scripts/releaseArtifacts.mjs')).href;

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'pi-bot-release-'));
  roots.push(root);

  return root;
}

function guardResult(root: string, version: string, planned = '1.2.3') {
  return spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { prepare } from ${JSON.stringify(guard)};
     await prepare({}, { nextRelease: { version: process.argv[1] } });`,
      version,
    ],
    { cwd: root, env: { ...process.env, RELEASE_VERSION: planned }, encoding: 'utf8' },
  );
}

function artifact(root: string, name: string) {
  const file = join(root, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, 'fixture');
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('actual semantic-release analyzer maps conventional commits to the expected releases', () => {
  const output = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { analyzeCommits } from '@semantic-release/commit-analyzer';
    import config from './release.config.mjs';
    const options = config.plugins[0][1];
    const messages = [
      'fix: preserve the key', 'perf: reduce startup work', 'feat(cli): add setup',
      'chore: update tooling', 'docs: explain installation',
      'feat!: replace configuration',
      'fix: change key format\\n\\nBREAKING CHANGE: migrate existing keys',
    ];
    const results = [];
    for (const message of messages) {
      results.push(await analyzeCommits(options, {
        cwd: process.cwd(), commits: [{ hash: 'abc123', message }], logger: { log() {} },
      }) ?? null);
    }
    console.log(JSON.stringify(results));
  `,
    ],
    { encoding: 'utf8' },
  );

  expect(JSON.parse(output)).toEqual(['patch', 'patch', 'minor', null, null, 'major', 'major']);
});

test('rejects publication if the planned version changed, before checking files', () => {
  const result = guardResult(fixture(), '2.0.0');
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('Release version changed after planning');
});

test('requires both architectures, their checksums, and the installer before publication', () => {
  const root = fixture();
  const files = [
    'out/backend/pi-bot-1.2.3-linux-x64.tar.gz',
    'out/backend/pi-bot-1.2.3-linux-x64.tar.gz.sha256',
    'out/backend/pi-bot-1.2.3-linux-arm64.tar.gz',
    'out/backend/pi-bot-1.2.3-linux-arm64.tar.gz.sha256',
    'scripts/installBackend.sh',
  ];

  for (const file of files) {
    const result = guardResult(root, '1.2.3');
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(file);
    artifact(root, file);
  }
  expect(guardResult(root, '1.2.3').status).toBe(0);
});

test('release configuration publishes only GitHub assets and not npm packages', () => {
  const output = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import config from './release.config.mjs';
    console.log(JSON.stringify(config));
  `,
    ],
    { encoding: 'utf8' },
  );
  const config: {
    branches: Array<string>;
    plugins: Array<string | [string, { assets?: Array<string> }]>;
  } = JSON.parse(output);
  expect(config.branches).toEqual(['main']);
  const plugins = config.plugins.map((plugin) => (typeof plugin === 'string' ? plugin : plugin[0]));
  expect(plugins).not.toContain('@semantic-release/npm');
  expect(config.plugins).toContainEqual([
    '@semantic-release/github',
    expect.objectContaining({ assets: ['out/backend/*.tar.gz*', 'scripts/installBackend.sh'] }),
  ]);
});
