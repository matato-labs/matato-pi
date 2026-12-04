import { cp, rm } from 'node:fs/promises';

import { build } from 'esbuild';

await rm('dist/desktop', { recursive: true, force: true });

const options = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  external: ['electron'],
};

await build({
  ...options,
  entryPoints: ['src/desktop/main.ts'],
  outfile: 'dist/desktop/main.js',
  format: 'esm',
});

await build({
  ...options,
  entryPoints: ['src/desktop/preload.ts'],
  outfile: 'dist/desktop/preload.cjs',
  format: 'cjs',
});

await build({
  entryPoints: ['src/desktop/setup/setup.tsx'],
  outfile: 'dist/desktop/setup/setup.js',
  bundle: true,
  platform: 'browser',
  format: 'iife',
  define: { 'process.env.NODE_ENV': '"production"' },
});

await cp('src/desktop/setup/index.html', 'dist/desktop/setup/index.html');
await cp('src/desktop/setup/setup.css', 'dist/desktop/setup/setup.css');
