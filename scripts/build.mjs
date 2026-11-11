import { build } from 'esbuild';

import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';

const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

await rm('dist/desktop', { recursive: true, force: true });

await build({
  entryPoints: ['src/server/main.ts', 'src/desktop/main.ts', 'src/cli/main.ts'],
  outdir: 'dist',
  outbase: 'src',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  external: ['../../package.json'],
  sourcemap: true,
});
await build({
  entryPoints: ['src/subscriptions/worker.mjs'],
  outfile: 'dist/piPackage/subscriptionWorker.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
});
await cp('src/storage/migrations', 'dist/storage/migrations', { recursive: true });
await mkdir('dist/piPackage', { recursive: true });
await build({
  entryPoints: [
    'pi-package/extensions/automations.ts',
    'pi-package/extensions/bot-messages.ts',
    'pi-package/extensions/channels.ts',
    'pi-package/extensions/browser.ts',
    'pi-package/extensions/memory.ts',
    'pi-package/extensions/secrets.ts',
    'pi-package/extensions/subscriptions.ts',
  ],
  outdir: 'dist/piPackage/extensions',
  // Pi supplies its runtime imports when it loads extensions.
  external: ['@earendil-works/pi-coding-agent'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
});
// External Pi workers cannot resolve dependencies inside Electron's ASAR archive.
const mcpRequire = createRequire(import.meta.resolve('@playwright/mcp'));
for (const name of ['@playwright/mcp', 'playwright', 'playwright-core']) {
  await cp(
    dirname(mcpRequire.resolve(`${name}/package.json`)),
    join('dist/piPackage/node_modules', name),
    { recursive: true, filter: (source) => basename(source) !== 'node_modules' },
  );
}
await cp('pi-package/skills', 'dist/piPackage/skills', { recursive: true });
await writeFile(
  'dist/piPackage/package.json',
  JSON.stringify({
    name: 'matato-pi-tools',
    version,
    private: true,
    type: 'module',
    dependencies: { '@playwright/mcp': '0.0.84' },
    pi: {
      extensions: [
        './extensions/automations.js',
        './extensions/bot-messages.js',
        './extensions/channels.js',
        './extensions/browser.js',
        './extensions/memory.js',
        './extensions/secrets.js',
        './extensions/subscriptions.js',
      ],
      skills: ['./skills'],
    },
  }),
);
await build({
  entryPoints: ['src/desktop/preload.ts'],
  outdir: 'dist/desktop',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
  target: 'node22',
});
