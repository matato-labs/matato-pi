import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

function github(...args) {
  return execFileSync('gh', args, { encoding: 'utf8' }).trim();
}

const channel = process.env.RELEASE_CHANNEL;
if (channel !== 'stable' && channel !== 'nightly') throw new Error('Invalid release channel');

const repository = process.env.GITHUB_REPOSITORY;
if (!repository) throw new Error('GITHUB_REPOSITORY is required');

const source = channel === 'nightly' ? 'origin/main' : process.env.RELEASE_REF || 'origin/main';
const ref = git('rev-parse', '--verify', '--end-of-options', `${source}^{commit}`);
git('merge-base', '--is-ancestor', ref, 'origin/main');
const runs = JSON.parse(
  github(
    'run',
    'list',
    '--repo',
    repository,
    '--workflow',
    'typescript.yml',
    '--branch',
    'main',
    '--event',
    'push',
    '--status',
    'success',
    '--commit',
    ref,
    '--limit',
    '1',
    '--json',
    'headSha',
  ),
);
if (!runs.some((run) => run.headSha === ref))
  throw new Error('The selected commit must pass TypeScript CI on main');

let version = process.env.RELEASE_VERSION;
if (channel === 'nightly') {
  const published = github(
    'api',
    '--paginate',
    `repos/${repository}/releases?per_page=100`,
    '--jq',
    '.[] | select(.prerelease and (.draft | not) and (.tag_name | contains("-nightly."))) | .target_commitish',
  );
  if (published.split('\n').includes(ref)) {
    appendFileSync(process.env.GITHUB_OUTPUT, 'skip=true\n');
    process.exit(0);
  }
  const base = JSON.parse(git('show', `${ref}:package.json`)).version;
  if (!/^\d+\.\d+\.\d+$/.test(base)) throw new Error('Package version must be a stable version');
  const date = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  version = `${base}-nightly.${date}.${process.env.GITHUB_RUN_ID}.${process.env.GITHUB_RUN_ATTEMPT}`;
} else if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version ?? '')) {
  throw new Error('Stable version must use major.minor.patch');
}

if (git('tag', '--list', `v${version}`)) throw new Error(`Tag v${version} already exists`);
if (channel === 'stable') {
  const tags = git('tag', '--list', 'v*')
    .split('\n')
    .filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag));
  const next = version.split('.').map(BigInt);
  for (const tag of tags) {
    const previous = tag.slice(1).split('.').map(BigInt);
    const changed = next.findIndex((part, index) => part !== previous[index]);
    if (changed < 0 || next[changed] < previous[changed])
      throw new Error('Stable version must increase');
  }
}
appendFileSync(
  process.env.GITHUB_OUTPUT,
  `skip=false\nref=${ref}\nversion=${version}\nchannel=${channel}\n`,
);
