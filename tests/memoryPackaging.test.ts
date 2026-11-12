import { expect, test } from 'vitest';

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

test('packaged memory, secret and webhook tools load with the Pi runtime', () => {
  const root = mkdtempSync(join(tmpdir(), 'memory-packaging-'));
  const env = {
    PATH: process.env.PATH,
    TMPDIR: tmpdir(),
    HOME: root,
    PI_CODING_AGENT_DIR: root,
    MATATO_PI_MEMORY_DIR: root,
    PI_OFFLINE: '1',
  };

  try {
    for (const directory of ['src', 'pi-package', 'node_modules']) {
      symlinkSync(resolve(directory), join(root, directory), 'dir');
    }

    const build = spawnSync(process.execPath, [resolve('scripts/build.mjs')], {
      cwd: root,
      env,
      encoding: 'utf8',
      timeout: 60_000,
    });

    expect(build.status, build.stderr).toBe(0);

    const manifest = JSON.parse(readFileSync(join(root, 'dist/piPackage/package.json'), 'utf8'));
    const entry = './extensions/memory.js';
    expect(manifest.pi.extensions).toContain(entry);
    expect(manifest.pi.extensions).toContain('./extensions/secrets.js');
    expect(manifest.pi.extensions).toContain('./extensions/webhooks.js');
    expect(readFileSync(join(root, 'dist/piPackage/skills/webhooks/SKILL.md'), 'utf8')).toContain(
      'webhookRotate',
    );

    const extension = join(root, 'dist/piPackage', entry);
    expect(readFileSync(extension, 'utf8')).toContain('from "@earendil-works/pi-coding-agent"');

    const loader = pathToFileURL(
      resolve(
        'pi-package/node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js',
      ),
    ).href;
    const loaded = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import assert from 'node:assert/strict';
        import { readFile } from 'node:fs/promises';
        import { loadExtensions } from ${JSON.stringify(loader)};
        const result = await loadExtensions([
          ${JSON.stringify(extension)},
          ${JSON.stringify(join(root, 'dist/piPackage/extensions/secrets.js'))},
          ${JSON.stringify(join(root, 'dist/piPackage/extensions/webhooks.js'))},
        ], process.cwd());
        assert.deepEqual(result.errors, []);
        assert.equal(result.extensions.length, 3);
        assert.deepEqual([...result.extensions[2].tools.keys()], [
          'webhookList', 'webhookCreate', 'webhookUpdate', 'webhookDelete', 'webhookRotate',
        ]);
        const secretTool = result.extensions[1].tools.get('getSecret').definition;
        assert.equal(secretTool.name, 'getSecret');
        assert.equal(typeof secretTool.execute, 'function');
        const tool = result.extensions[0].tools.get('memoryMutate').definition;
        await tool.execute('packaging-check', {
          path: 'global/packaging.md', oldText: '', newText: 'Packaged memory works.',
        });
        assert.equal(await readFile('global/packaging.md', 'utf8'), 'Packaged memory works.');
        console.log('memoryMutate registered and executed');`,
      ],
      { cwd: root, env, encoding: 'utf8', timeout: 30_000 },
    );

    expect(loaded.status, loaded.stderr).toBe(0);
    expect(loaded.stdout).toContain('memoryMutate registered and executed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000);
