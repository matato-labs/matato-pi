import { access } from 'node:fs/promises';
import { join } from 'node:path';

// Fail before tagging if publication no longer matches the artifacts built by the matrix.
export async function prepare(_config, { nextRelease }) {
  if (process.env.RELEASE_VERSION !== nextRelease.version)
    throw new Error('Release version changed after planning. Retry the release workflow.');

  for (const arch of ['x64', 'arm64']) {
    const archive = join('out/backend', `pi-bot-${nextRelease.version}-linux-${arch}.tar.gz`);
    await access(archive);
    await access(`${archive}.sha256`);
  }
  await access('scripts/installBackend.sh');
}
