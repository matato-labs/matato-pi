import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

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
    import { generateNotes } from '@semantic-release/release-notes-generator';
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
    const notes = await generateNotes(config.plugins[1][1], {
      cwd: process.cwd(),
      commits: [
        { hash: 'abc123', message: 'fix(cli): preserve the key' },
        { hash: 'def456', message: 'feat(backend): add setup' },
        { hash: 'fed321', message: 'fix(storage): change key format\\n\\nBREAKING CHANGE: migrate existing keys' },
      ],
      options: { repositoryUrl: 'https://github.com/LeonFelipeCordero/matato-pi.git' },
      lastRelease: { gitTag: 'v1.0.0', version: '1.0.0' },
      nextRelease: { gitTag: 'v2.0.0', version: '2.0.0' },
      logger: { log() {} },
    });
    assert.match(notes, /preserve the key/);
    assert.match(notes, /add setup/);
    assert.match(notes, /BREAKING CHANGES/);
    assert.match(notes, /migrate existing keys/);
    assert.match(notes, /compare\\/v1\\.0\\.0\\.\\.\\.v2\\.0\\.0/);
    console.log(JSON.stringify(results));
  `,
    ],
    { encoding: 'utf8' },
  );

  expect(JSON.parse(output)).toEqual(['patch', 'patch', 'minor', null, null, 'major', 'major']);
});

const trustedWorkflow = readFileSync('.github/workflows/trustedCi.yml', 'utf8');
const releaseWorkflow = readFileSync('.github/workflows/release.yml', 'utf8');
const owner = 'LeonFelipeCordero';
const repository = `${owner}/matato-pi`;

function allowed(workflow: string, github: object) {
  const expression = workflow.match(/    if: >-\n([\s\S]*?)(?=^    \S)/m)?.[1];
  expect(expression).toBeTruthy();
  return Boolean(runInNewContext(expression!, { github }, { timeout: 100 }));
}

function trustedEvent() {
  return {
    repository,
    repository_owner: owner,
    repository_owner_id: '123',
    actor: owner,
    actor_id: '123',
    triggering_actor: owner,
    event_name: 'push',
    ref: 'refs/heads/main',
    event: {
      pull_request: {
        head: { repo: { full_name: repository } },
        base: { repo: { full_name: repository }, ref: 'main' },
        state: 'open',
      },
    },
  };
}

function releaseEvent() {
  return {
    repository,
    repository_owner: owner,
    repository_owner_id: '123',
    event: {
      workflow_run: {
        conclusion: 'success',
        event: 'push',
        head_branch: 'main',
        head_repository: { full_name: repository },
        repository: { full_name: repository },
        path: '.github/workflows/trustedCi.yml',
        actor: { id: '123', login: owner },
        triggering_actor: { login: owner },
      },
    },
  };
}

test('trusted CI preserves the proxy contract, clean analysis, checks and read-only checkout', () => {
  expect(trustedWorkflow).toMatch(/^name: Trusted CI$/m);
  expect(trustedWorkflow.match(/^  \w+:$/gm)).toEqual([
    '  push:',
    '  pull_request:',
    '  validate:',
    '  checks:',
  ]);
  expect(trustedWorkflow).toContain('branches: [main]');
  expect(trustedWorkflow).toContain('types: [opened, synchronize, reopened, ready_for_review]');
  expect(trustedWorkflow).toContain('name: Validate trusted event');
  expect(trustedWorkflow).toContain('name: Trusted checks');
  expect(trustedWorkflow).toContain(
    'runs-on: matato-ci-${{ github.run_id }}-${{ github.run_attempt }}',
  );
  expect(trustedWorkflow).toContain('ref: ${{ github.sha }}');
  expect(trustedWorkflow).toContain('persist-credentials: false');
  expect(trustedWorkflow).toContain('contents: read');
  expect(trustedWorkflow).not.toMatch(
    /contents: write|workflow_dispatch|environment:|rootless|pull_request_target/,
  );
  expect(trustedWorkflow.indexOf('matis report')).toBeLessThan(
    trustedWorkflow.indexOf('- run: npm ci'),
  );
  for (const command of [
    'matis check --folder repository --format json',
    "jq -e '.findings == []'",
    'npm ci',
    'npm ci --ignore-scripts --prefix pi-package',
    'npm run check',
    'npm test',
    'npm run check --prefix pi-package',
    'npm test --prefix pi-package',
  ]) {
    expect(trustedWorkflow).toContain(command);
  }
});

test('trusted CI admits only owner main pushes and same-repository main PRs', () => {
  const github = trustedEvent();
  expect(allowed(trustedWorkflow, github)).toBe(true);
  github.event_name = 'pull_request';
  github.ref = 'refs/pull/87/merge';
  expect(allowed(trustedWorkflow, github)).toBe(true);

  for (const field of ['actor', 'actor_id', 'triggering_actor', 'repository'] as const) {
    expect(allowed(trustedWorkflow, { ...github, [field]: 'outsider' })).toBe(false);
  }
  github.event.pull_request.head.repo.full_name = 'outsider/fork';
  expect(allowed(trustedWorkflow, github)).toBe(false);
  github.event.pull_request.head.repo.full_name = repository;
  github.event.pull_request.base.ref = 'other';
  expect(allowed(trustedWorkflow, github)).toBe(false);
  github.event.pull_request.base.ref = 'main';
  github.event.pull_request.base.repo.full_name = 'outsider/fork';
  expect(allowed(trustedWorkflow, github)).toBe(false);
  expect(allowed(trustedWorkflow, { ...trustedEvent(), ref: 'refs/heads/other' })).toBe(false);
  expect(allowed(trustedWorkflow, { ...trustedEvent(), event_name: 'workflow_dispatch' })).toBe(
    false,
  );
});

test('release gate requires successful trusted main pushes and exact repository/workflow identity', () => {
  const github = releaseEvent();
  expect(allowed(releaseWorkflow, github)).toBe(true);
  for (const [key, value] of [
    ['conclusion', 'failure'],
    ['conclusion', 'cancelled'],
    ['conclusion', 'skipped'],
    ['event', 'pull_request'],
    ['event', 'workflow_dispatch'],
    ['head_branch', 'other'],
    ['path', '.github/workflows/typescript.yml'],
  ]) {
    expect(
      allowed(releaseWorkflow, {
        ...github,
        event: { workflow_run: { ...github.event.workflow_run, [key]: value } },
      }),
    ).toBe(false);
  }
  for (const key of ['head_repository', 'repository'] as const) {
    expect(
      allowed(releaseWorkflow, {
        ...github,
        event: {
          workflow_run: { ...github.event.workflow_run, [key]: { full_name: 'outsider/fork' } },
        },
      }),
    ).toBe(false);
  }
  expect(allowed(releaseWorkflow, { ...github, repository: 'outsider/fork' })).toBe(false);
  for (const actor of [
    { id: 'outsider', login: owner },
    { id: '123', login: 'outsider' },
  ]) {
    expect(
      allowed(releaseWorkflow, {
        ...github,
        event: { workflow_run: { ...github.event.workflow_run, actor } },
      }),
    ).toBe(false);
  }
  github.event.workflow_run.triggering_actor.login = 'outsider';
  expect(allowed(releaseWorkflow, github)).toBe(false);
});

test('release uses a serialized hosted exact-SHA build and only the release job can publish', () => {
  expect(releaseWorkflow).toContain('workflows: [Trusted CI]');
  expect(releaseWorkflow).toContain('types: [completed]');
  expect(releaseWorkflow).toContain('branches: [main]');
  expect(releaseWorkflow).toContain('cancel-in-progress: false');
  expect(releaseWorkflow).toContain('queue: max');
  expect(releaseWorkflow).toContain('runs-on: ubuntu-24.04');
  expect(releaseWorkflow).toContain('ref: ${{ github.event.workflow_run.head_sha }}');
  expect(releaseWorkflow).toContain('fetch-depth: 0');
  expect(releaseWorkflow).toContain('persist-credentials: false');
  expect(releaseWorkflow.match(/contents: write/g)).toHaveLength(1);
  expect(releaseWorkflow).toContain('    permissions:\n      contents: write');
  expect(releaseWorkflow).not.toMatch(
    /pull_request_target|self-hosted|continue-on-error|\|\| true/,
  );
  for (const workflow of [trustedWorkflow, releaseWorkflow]) {
    expect(workflow).toContain('node-version: 24');
    expect(workflow).toContain('Cache Electron through the GitHub release API');
  }
  for (const action of `${trustedWorkflow}\n${releaseWorkflow}`.matchAll(/uses: (.+)/g)) {
    expect(action[1]).toMatch(/@[a-f0-9]{40} /);
  }
  expect(releaseWorkflow).toContain('scripts/release.sh version --ci');
  expect(releaseWorkflow).toContain('scripts/release.sh status');
  expect(releaseWorkflow).toContain('scripts/release.sh build');
  expect(releaseWorkflow).toContain('scripts/release.sh publish');
  expect(releaseWorkflow.match(/if: steps.status.outputs.state != 'published'/g)).toHaveLength(4);
  expect(releaseWorkflow).toContain(
    'https://github.com/AppImage/appimagetool/releases/download/1.9.1/appimagetool-x86_64.AppImage',
  );
  expect(releaseWorkflow).toMatch(/[a-f0-9]{64}  appimagetool.*sha256sum --check/);
});
