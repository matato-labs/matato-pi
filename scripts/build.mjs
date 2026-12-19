import { build } from 'esbuild';

import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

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
await rm('dist/storage/migrations', { recursive: true, force: true });
await cp('src/storage/migrations', 'dist/storage/migrations', { recursive: true });
await rm('dist/piPackage', { recursive: true, force: true });
await mkdir('dist/piPackage', { recursive: true });
await build({
  entryPoints: ['pi-package/extensions/mcp.ts'],
  outdir: 'dist/piPackage/extensions',
  // Pi supplies its runtime imports when it loads extensions.
  external: ['@earendil-works/pi-coding-agent'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
});
await build({
  entryPoints: ['src/server/mcp/pdf/worker.ts'],
  outfile: 'dist/server/pdf/worker.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // LibPDF's CommonJS dependencies load Node built-ins through require().
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});
const pdfRequire = createRequire(import.meta.url);
await cp(
  join(dirname(pdfRequire.resolve('@libpdf/core/package.json')), 'LICENSE.md'),
  'dist/server/pdf/LICENSE.LibPDF.md',
);
await cp('pi-package/skills', 'dist/piPackage/skills', { recursive: true });
await writeFile(
  'dist/piPackage/package.json',
  JSON.stringify({
    name: 'matato-pi-tools',
    version,
    private: true,
    type: 'module',
    pi: {
      extensions: ['./extensions/mcp.js'],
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
