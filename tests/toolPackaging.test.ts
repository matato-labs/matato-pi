import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'vitest';

type ToolsManifest = { pi: { extensions: Array<string>; skills: Array<string> } };

test('build packages every declared Pi extension, including memory, with matching metadata', () => {
  execFileSync(process.execPath, ['scripts/build.mjs'], { timeout: 30_000, stdio: 'pipe' });

  const source = JSON.parse(readFileSync('pi-package/package.json', 'utf8')) as ToolsManifest;
  const packaged = JSON.parse(readFileSync('dist/piPackage/package.json', 'utf8')) as ToolsManifest;
  const extensions = source.pi.extensions.map((path) => path.replace(/\.ts$/, '.js'));

  expect(packaged.pi.extensions).toEqual(extensions);
  expect(packaged.pi.extensions).toContain('./extensions/memory.js');
  expect(packaged.pi.skills).toEqual(source.pi.skills);
  for (const extension of extensions) {
    expect(existsSync(join('dist/piPackage', extension))).toBe(true);
  }
  expect(existsSync('dist/piPackage/skills/memory/SKILL.md')).toBe(true);
}, 35_000);
