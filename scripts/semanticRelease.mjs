import semanticRelease from 'semantic-release';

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
