import { spawnSync } from 'node:child_process';

import { expect, test } from 'vitest';

function checkTitle(...args: Array<string>) {
  return spawnSync(process.execPath, ['scripts/checkPrTitle.mjs', ...args], { encoding: 'utf8' });
}

test.each([
  'feat',
  'fix',
  'perf',
  'docs',
  'style',
  'refactor',
  'test',
  'build',
  'ci',
  'chore',
  'revert',
])('accepts %s with a component and description', (type) => {
  expect(checkTitle(`${type}(cli): add setup`).status).toBe(0);
});

test('accepts breaking changes and treats shell syntax as title text', () => {
  expect(checkTitle('feat(api)!: replace configuration').status).toBe(0);
  expect(checkTitle('fix(cli): handle $(exit 1) and `exit 1` literally').status).toBe(0);
});

test.each([
  'add setup',
  'Feat(cli): add setup',
  'feature(cli): add setup',
  'feat: add setup',
  'feat(): add setup',
  'feat( ): add setup',
  'feat(cli):',
  'feat(cli): ',
  'feat(cli):add setup',
  'feat(cli):  add setup',
  ' feat(cli): add setup',
  'feat(cli): add setup ',
  'feat(cli): add\nsetup',
  'feat(cli): add\rsetup',
  'feat(cli): add setup\n',
])('rejects invalid title %j with guidance', (title) => {
  const result = checkTitle(title);

  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Expected type(component): description');
});

test('requires exactly one quoted title argument', () => {
  expect(checkTitle().status).toBe(1);
  expect(checkTitle('').status).toBe(1);
  expect(checkTitle('feat(cli): add setup', 'extra').status).toBe(1);
});
