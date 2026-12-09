import { build } from 'esbuild';
import { copyFile } from 'node:fs/promises';
import { resolve } from 'node:path';

// The npm release is CLI-only. Compile its exact source revision from the lockfile.
// Ship the result, not the build toolchain or an npm process.
await build({
  entryPoints: ['scripts/portkey/router.mjs'],
  outfile: 'dist/speech/portkey.mjs',
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  inject: [resolve('scripts/portkey/transport.mjs')],
  define: { 'process.env': '{}' },
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});

await copyFile('node_modules/@portkey-ai/gateway/LICENSE', 'dist/speech/LICENSE.Portkey');
