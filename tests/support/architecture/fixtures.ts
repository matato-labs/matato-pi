import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach } from 'vitest';

const roots: Array<string> = [];
const moduleContent = 'export const value = 1; export interface Port {}';
const defaultFiles = [
  'shared/types.ts',
  'ui/index.ts',
  'domain/orders/index.ts',
  'domain/orders/private.ts',
  'domain/inventory/index.ts',
  'domain/inventory/private.ts',
  'domain/inventory/nested/index.ts',
  'domain/sessions/index.ts',
  'domain/sessions/types.ts',
  'domain/browser/index.ts',
  'domain/browser/types.ts',
  'storage/index.ts',
  'pi/index.ts',
  'channel/index.ts',
  'browser/index.ts',
  'server/index.ts',
  'server/view.tsx',
  'desktop/index.ts',
  'cli/index.ts',
];

export function projectFixture(
  overrides: Record<string, string> = {},
  options: { defaults?: boolean; paths?: Record<string, Array<string>> } = {},
): string {
  const root = mkdtempSync(join(tmpdir(), 'matato-pi-architecture-'));
  roots.push(root);
  mkdirSync(join(root, 'src'), { recursive: true });
  const defaults =
    options.defaults === false
      ? {}
      : Object.fromEntries(defaultFiles.map((file) => [`src/${file}`, moduleContent]));
  const files = {
    ...defaults,
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        module: 'ESNext',
        moduleResolution: 'Bundler',
        jsx: 'react-jsx',
        allowImportingTsExtensions: true,
        noEmit: true,
        baseUrl: '.',
        paths: options.paths,
      },
      include: ['src'],
    }),
    ...overrides,
  };

  for (const [file, content] of Object.entries(files)) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }

  return join(root, 'tsconfig.json');
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
