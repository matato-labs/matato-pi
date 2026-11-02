import { execFileSync, spawnSync } from 'node:child_process';

import { prepare } from './releaseArtifacts.mjs';

const version = process.env.RELEASE_VERSION;
if (!version || !/^\d+\.\d+\.\d+$/.test(version))
  throw new Error('Recovery requires an existing stable version such as 1.2.3.');
if (process.argv.slice(2).some((argument) => argument !== '--verify'))
  throw new Error('Only --verify is supported.');

const tag = `v${version}`;
const git = (args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const head = git(['rev-parse', 'HEAD']);
const refs = git(['ls-remote', '--tags', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`])
  .split('\n')
  .map((line) => line.split(/\s+/));
const remoteCommit = refs.find(([, ref]) => ref?.endsWith('^{}'))?.[0] ?? refs[0]?.[0];
if (head !== remoteCommit)
  throw new Error('Recovery tag does not match the checked-out commit. Refusing publication.');

if (!process.argv.includes('--verify')) {
  await prepare({}, { nextRelease: { version } });
  const gh = (args) => execFileSync('gh', args, { stdio: 'inherit' });
  const release = spawnSync('gh', ['release', 'view', tag], { stdio: 'ignore' });
  if (release.status !== 0)
    gh(['release', 'create', tag, '--verify-tag', '--generate-notes', '--draft']);

  const assets = ['scripts/installBackend.sh'];
  for (const arch of ['x64', 'arm64']) {
    const archive = `out/backend/pi-bot-${version}-linux-${arch}.tar.gz`;
    assets.push(archive, `${archive}.sha256`);
  }
  gh(['release', 'upload', tag, ...assets, '--clobber']);
  gh(['release', 'edit', tag, '--draft=false']);
}
