import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createScriptArtifacts } from './index.ts';

let directory: string;
let workspace: string;
let artifacts: ReturnType<typeof createScriptArtifacts>;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'subscription-artifacts-'));
  workspace = join(directory, 'workspace');
  await mkdir(workspace);
  artifacts = createScriptArtifacts(workspace, join(directory, 'artifacts'));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('script snapshots', () => {
  it('pins complete read-only content and deduplicates concurrent snapshots', async () => {
    const source = 'export async function run() {}';
    await writeFile(join(workspace, 'script.mjs'), source);
    const versions = await Promise.all(
      Array.from({ length: 4 }, () => artifacts.snapshot('script.mjs')),
    );
    expect(new Set(versions).size).toBe(1);
    const original = versions[0];
    expect(isAbsolute(original)).toBe(true);
    expect((await stat(original)).mode & 0o222).toBe(0);
    await writeFile(join(workspace, 'script.mjs'), 'export async function run() { return 2; }');
    expect(await artifacts.snapshot('script.mjs')).not.toBe(original);
    expect(await readFile(original, 'utf8')).toBe(source);
  });

  it('rejects traversal, non-mjs, oversized files, directories, and escaping symlinks', async () => {
    await writeFile(join(directory, 'outside.mjs'), 'export const run = () => {};');
    await symlink(join(directory, 'outside.mjs'), join(workspace, 'link.mjs'));
    await writeFile(join(workspace, 'large.mjs'), ' '.repeat(65_537));
    await writeFile(join(workspace, 'script.js'), '');
    await mkdir(join(workspace, 'directory.mjs'));
    for (const path of [
      '../outside.mjs',
      join(directory, 'outside.mjs'),
      'link.mjs',
      'large.mjs',
      'script.js',
      'directory.mjs',
    ])
      await expect(artifacts.snapshot(path)).rejects.toThrow();
  });

  it('accepts a contained symlink but rejects artifact storage inside the workspace', async () => {
    await writeFile(join(workspace, 'script.mjs'), 'export const run = () => {};');
    await symlink(join(workspace, 'script.mjs'), join(workspace, 'link.mjs'));
    expect(await artifacts.snapshot('link.mjs')).toBe(await artifacts.snapshot('script.mjs'));
    const invalid = createScriptArtifacts(workspace, join(workspace, 'artifacts'));
    await expect(invalid.snapshot('script.mjs')).rejects.toThrow('outside workspace');
  });

  it.each([
    'import "./helper.mjs";',
    'export * from "npm-package";',
    'export { x } from "./helper.mjs";',
    'const x = import("./helper.mjs");',
    'const x = import("node:" + "fs");',
    'const name = "node:fs"; const x = import(name);',
    'const x = import(`./helper.mjs`);',
    'const x = import(/* comment */ "\\u002e/helper.mjs");',
    'import source wasm from "./helper.wasm";',
  ])('rejects non-built-in or computed imports: %s', async (source) => {
    await writeFile(join(workspace, 'script.mjs'), source);
    await expect(artifacts.snapshot('script.mjs')).rejects.toThrow();
  });

  it('allows static, re-exported, and literal dynamic Node imports without matching comments', async () => {
    await writeFile(
      join(workspace, 'script.mjs'),
      `
      import fs from 'node:fs';
      export { basename } from 'path';
      // import('./not-real.mjs')
      const text = "import('not-a-dependency')";
      export async function run() { await import(/* comment */ 'node:crypto'); }
    `,
    );
    expect(await artifacts.snapshot('script.mjs')).toMatch(/[a-f0-9]{64}\.mjs$/);
  });
});
