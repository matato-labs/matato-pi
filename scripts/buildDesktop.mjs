import { cp, mkdir, rm } from 'node:fs/promises';

import { build } from 'esbuild';

await rm('dist/desktop', { recursive: true, force: true });

// Ship the Compose seccomp profile, not the browser worker or server source.
const policy = 'dist/deployment/container/browser';
await mkdir(policy, { recursive: true });
for (const file of ['chromiumSeccomp.json', 'seccompLicense.txt', 'LICENSE.moby'])
  await cp(`container/browser/${file}`, `${policy}/${file}`);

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
