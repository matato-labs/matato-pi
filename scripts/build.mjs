import { build } from 'esbuild';

import { cp, mkdir, writeFile } from 'node:fs/promises';

await build({
  entryPoints: ['src/server/main.ts', 'src/desktop/main.ts'],
  outdir: 'dist',
  outbase: 'src',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  sourcemap: true,
});
await cp('src/storage/migrations', 'dist/storage/migrations', { recursive: true });
await mkdir('dist/piPackage', { recursive: true });
await build({
  entryPoints: [
    'pi-package/extensions/automations.ts',
    'pi-package/extensions/bot-messages.ts',
    'pi-package/extensions/channels.ts',
  ],
  outdir: 'dist/piPackage/extensions',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
});
await cp('pi-package/skills', 'dist/piPackage/skills', { recursive: true });
await writeFile(
  'dist/piPackage/package.json',
  JSON.stringify({
    name: 'pi-bot-tools',
    version: '0.2.0',
    private: true,
    type: 'module',
    pi: {
      extensions: [
        './extensions/automations.js',
        './extensions/bot-messages.js',
        './extensions/channels.js',
      ],
      skills: ['./skills'],
    },
  }),
);
await build({
  entryPoints: ['src/desktop/preload.ts'],
  outfile: 'dist/desktop/preload.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
  target: 'node22',
});
