import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

import { build } from 'esbuild';
import { expect, it } from 'vitest';

it('runs bundled validation and workers from the ASAR-unpacked tools directory without SDK dependencies', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'subscription-packaged-'));
  try {
    const adapter = join(directory, 'app.asar', 'dist', 'server', 'adapter.js');
    const worker = join(
      directory,
      'app.asar.unpacked',
      'dist',
      'piPackage',
      'subscriptionWorker.js',
    );
    await Promise.all([
      build({
        entryPoints: ['src/subscriptions/index.ts'],
        outfile: adapter,
        bundle: true,
        packages: 'external',
        platform: 'node',
        format: 'esm',
        target: 'node22',
      }),
      build({
        entryPoints: ['src/subscriptions/worker.mjs'],
        outfile: worker,
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node22',
      }),
    ]);
    await writeFile(join(directory, 'package.json'), '{"type":"module"}');
    const workspace = join(directory, 'workspace');
    await mkdir(workspace);
    await writeFile(
      join(workspace, 'script.mjs'),
      `
      import { basename } from 'node:path';
      export async function run({ config, emit }) {
        console.log('not protocol');
        await emit({ id: 'packaged', text: basename(config.path), checkpoint: 'done' });
      }
    `,
    );
    const smoke = join(directory, 'smoke.mjs');
    await writeFile(
      smoke,
      `
      import { createScriptArtifacts, createSubscriptionRunner } from ${JSON.stringify(pathToFileURL(adapter).href)};
      const events = [];
      const artifact = await createScriptArtifacts(${JSON.stringify(workspace)}, ${JSON.stringify(join(directory, 'artifacts'))}).snapshot('script.mjs');
      const exit = new Promise(resolve => {
        createSubscriptionRunner().start({
          artifact, config: { path: '/a/b' }, checkpoint: null,
          onEvent: async event => { events.push(event); },
          onExit: error => resolve(error ?? null),
        }).catch(() => resolve('startup failed'));
      });
      console.log(JSON.stringify({ error: await exit, events }));
    `,
    );
    // Running outside the checkout proves the bundled worker needs no SDK or package resolution.
    const result = await promisify(execFile)(process.execPath, [smoke], {
      cwd: resolve('/'),
      timeout: 10_000,
      env: { ELECTRON_RUN_AS_NODE: '1' },
    });
    expect(JSON.parse(result.stdout)).toEqual({
      error: null,
      events: [{ id: 'packaged', text: 'b', checkpoint: 'done' }],
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
