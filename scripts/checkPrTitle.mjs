const [title, ...extra] = process.argv.slice(2);
const convention =
  /^(feat|fix|perf|docs|style|refactor|test|build|ci|chore|revert)\([^\s()]+\)!?: \S[^\r\n]*$/u;

if (!title || extra.length || title.trim() !== title || !convention.test(title)) {
  console.error(
    'Expected type(component): description, with optional ! before the colon.\n' +
      'Types: feat, fix, perf, docs, style, refactor, test, build, ci, chore, revert.\n' +
      'Usage: npm run check:pr-title -- "feat(cli): add setup"',
  );
  process.exitCode = 1;
}
