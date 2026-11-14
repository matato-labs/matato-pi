import { execFileSync } from 'node:child_process';

import { analyzeCommits } from '@semantic-release/commit-analyzer';
import semanticRelease from 'semantic-release';

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

function stableTags(...args) {
  return git('tag', '--sort=-version:refname', ...args)
    .split('\n')
    .filter((tag) => /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(tag));
}

async function ciVersion() {
  const exact = stableTags('--points-at', 'HEAD')[0];
  if (exact) return exact.slice(1);

  const previous = stableTags('--merged', 'HEAD')[0];
  const range = previous ? `${previous}..HEAD` : 'HEAD';
  const commits = git('log', '--format=%H%x00%B%x00', range)
    .split('\0\n')
    .filter(Boolean)
    .map((entry) => {
      const [hash, message] = entry.split('\0');
      return { hash, message };
    });
  const releaseType = await analyzeCommits(
    { preset: 'conventionalcommits' },
    { cwd: process.cwd(), commits, logger: { log() {} } },
  );
  // Delayed successful runs must not reuse a version published by a newer SHA.
  const latest = stableTags()[0];
  if (!latest) return '1.0.0';

  const [major, minor, patch] = latest.slice(1).split('.').map(Number);
  if (releaseType === 'major') return `${major + 1}.0.0`;
  if (releaseType === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

if (process.argv[2] === '--ci') {
  console.log(await ciVersion());
} else {
  const result = await semanticRelease(
    {
      dryRun: true,
      ci: false,
      plugins: [
        ['@semantic-release/commit-analyzer', { preset: 'conventionalcommits' }],
        ['@semantic-release/release-notes-generator', { preset: 'conventionalcommits' }],
      ],
    },
    { stdout: process.stderr, stderr: process.stderr },
  );

  if (!result) {
    console.error('No release needed. Run version on main with fetched tags.');
    process.exitCode = 1;
  } else {
    console.log(result.nextRelease.version);
  }
}
