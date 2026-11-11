import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ValidationError } from '../domain/settings/index.ts';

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
      'missing.mjs',
    ])
      await expect(artifacts.snapshot(path)).rejects.toMatchObject({
        errors: { scriptPath: [expect.any(String)] },
      });
  });

  it('rejects a FIFO without waiting for a writer', async () => {
    execFileSync('mkfifo', [join(workspace, 'fifo.mjs')]);
    // Kill the whole probe on regression, including a thread blocked in open().
    const result = execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        `
      import assert from 'node:assert/strict';
      import { createScriptArtifacts } from ${JSON.stringify(new URL('./artifacts.ts', import.meta.url).href)};
      await assert.rejects(
        createScriptArtifacts(${JSON.stringify(workspace)}, ${JSON.stringify(join(directory, 'artifacts'))}).snapshot('fifo.mjs'),
        { errors: { scriptPath: ['Choose a regular .mjs file'] } },
      );
      console.log('FIFO rejected');
    `,
      ],
      { timeout: 5000, killSignal: 'SIGKILL', encoding: 'utf8' },
    );

    expect(result.trim()).toBe('FIFO rejected');
  });

  it('does not classify managed storage failures as script validation', async () => {
    await writeFile(join(workspace, 'script.mjs'), 'export const run = () => {};');
    await writeFile(join(directory, 'artifacts'), 'not a directory');
    await expect(artifacts.snapshot('script.mjs')).rejects.not.toBeInstanceOf(ValidationError);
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
    await expect(artifacts.snapshot('script.mjs')).rejects.toMatchObject({
      errors: { scriptPath: ['Use valid module syntax and only literal Node built-in imports'] },
    });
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
