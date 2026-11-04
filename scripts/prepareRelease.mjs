import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

const channel = process.env.RELEASE_CHANNEL;
if (channel !== 'stable' && channel !== 'prerelease') throw new Error('Invalid release channel');

const source = process.env.RELEASE_REF || 'origin/main';
const ref = git('rev-parse', '--verify', '--end-of-options', `${source}^{commit}`);
git('merge-base', '--is-ancestor', ref, 'origin/main');
const runs = JSON.parse(
  execFileSync(
    'gh',
    [
      'run',
      'list',
      '--repo',
      process.env.GITHUB_REPOSITORY,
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
    ],
    { encoding: 'utf8' },
  ),
);
if (!runs.some((run) => run.headSha === ref))
  throw new Error('The selected commit must pass TypeScript CI on main');

let version = process.env.RELEASE_VERSION;
if (channel === 'prerelease') version = JSON.parse(git('show', `${ref}:package.json`)).version;
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version ?? '')) {
  throw new Error('Version must use major.minor.patch');
}
const tag = channel === 'prerelease' ? `build-${ref}` : `v${version}`;
if (git('tag', '--list', tag)) {
  if (channel === 'stable') throw new Error(`Tag ${tag} already exists`);
  appendFileSync(process.env.GITHUB_OUTPUT, 'skip=true\n');
  process.exit(0);
}
if (channel === 'stable') {
  const tags = git('tag', '--list', 'v*')
    .split('\n')
    .filter((item) => /^v\d+\.\d+\.\d+$/.test(item));
  const next = version.split('.').map(BigInt);
  for (const previousTag of tags) {
    const previous = previousTag.slice(1).split('.').map(BigInt);
    const changed = next.findIndex((part, index) => part !== previous[index]);
    if (changed < 0 || next[changed] < previous[changed])
      throw new Error('Stable version must increase');
  }
}
appendFileSync(
  process.env.GITHUB_OUTPUT,
  `skip=false\nref=${ref}\nversion=${version}\ntag=${tag}\nchannel=${channel}\n`,
);
