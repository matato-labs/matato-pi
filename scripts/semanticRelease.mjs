import { appendFileSync } from 'node:fs';

import semanticRelease from 'semantic-release';

const result = await semanticRelease();

if (result) {
  appendFileSync(process.env.GITHUB_OUTPUT, `new_release_version=${result.nextRelease.version}\n`);
}
