import { execFileSync } from 'node:child_process';
import { appendFile } from 'node:fs/promises';

import semanticRelease from 'semantic-release';

if (!process.env.GITHUB_OUTPUT) throw new Error('Release planning requires GITHUB_OUTPUT.');

if (process.env.RECOVER_VERSION) {
  execFileSync(process.execPath, ['scripts/recoverRelease.mjs', '--verify'], {
    stdio: 'inherit',
    env: { ...process.env, RELEASE_VERSION: process.env.RECOVER_VERSION },
  });
  await appendFile(
    process.env.GITHUB_OUTPUT,
    `version=${process.env.RECOVER_VERSION}\nrecovery=true\n`,
  );
} else {
  const result = await semanticRelease({ dryRun: true });
  const version = result ? result.nextRelease.version : '';
  await appendFile(process.env.GITHUB_OUTPUT, `version=${version}\nrecovery=false\n`);
}
