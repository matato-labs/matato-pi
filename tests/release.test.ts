import { execFileSync } from 'node:child_process';

import { expect, test } from 'vitest';

test('release configuration uses Conventional Commits and keeps releases draft until packages pass', () => {
  const output = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import assert from 'node:assert/strict';
    import { analyzeCommits } from '@semantic-release/commit-analyzer';
    import config from './release.config.mjs';
    assert.deepEqual(config.branches, ['main']);
    assert.equal(config.plugins.some(([name]) => name === '@semantic-release/npm'), false);
    const github = config.plugins.find(([name]) => name === '@semantic-release/github')[1];
    assert.equal(github.draftRelease, true);
    const messages = [
      'fix(cli): preserve the key', 'perf(api): reduce startup work',
      'feat(backend): add setup', 'chore(ci): update tooling', 'docs(cli): explain setup',
      'feat(backend)!: replace configuration',
      'fix(storage): change key format\\n\\nBREAKING CHANGE: migrate existing keys',
    ];
    const results = [];
    for (const message of messages) {
      results.push(await analyzeCommits(config.plugins[0][1], {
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
