import { dirname, relative, sep } from 'node:path';
import { expect, test } from 'vitest';

import { projectFixture } from './support/architecture/fixtures.ts';
import { readGraph } from './support/architecture/graph.ts';
import { architectureChecks } from './support/architecture/rules.ts';

type ImportCase = [source: string, targets: Array<string>];

function imports(cases: Array<ImportCase>, typeOnly = false): Record<string, string> {
  return Object.fromEntries(
    cases.map(([source, targets]) => {
      const declarations = targets.map((target) => {
        const specifier = target.startsWith('src/')
          ? `./${relative(dirname(source), target).split(sep).join('/')}`
          : target;

        return `import ${typeOnly ? 'type { Port } from ' : ''}${JSON.stringify(specifier)};`;
      });

      return [source, declarations.join('\n')];
    }),
  );
}

function violations(config: string): Array<string> {
  return architectureChecks(readGraph(config)).flatMap((check) => check.violations);
}

test('rejects forbidden layer, implementation, and cross-domain dependencies', () => {
  const layers = [
    'domain/orders',
    'storage',
    'pi',
    'channel',
    'browser',
    'server',
    'desktop',
    'cli',
    'ui',
  ];
  const targets = (names: Array<string>) => names.map((name) => `src/${name}/index.ts`);
  const hostPackages = [
    'better-sqlite3',
    'fastify',
    '@napi-rs/keyring',
    '@playwright/mcp',
    'playwright',
    'playwright-core',
  ];
  const cases: Array<ImportCase> = [
    [
      'src/shared/consumer.ts',
      [...targets(layers), 'node:crypto', 'fs/promises', 'electron/common', ...hostPackages],
    ],
    [
      'src/ui/consumer.tsx',
      [
        ...targets(layers.filter((name) => name !== 'ui')),
        'node:path',
        'fs',
        'electron',
        ...hostPackages,
      ],
    ],
    [
      'src/domain/orders/consumer.ts',
      [
        ...targets(layers.filter((name) => name !== 'domain/orders')),
        'src/domain/inventory/private.ts',
        'src/domain/inventory/nested/index.ts',
        'fs',
        'node:fs/promises',
        'child_process',
        'node:process',
        'http',
        'node:https',
        'node:net',
        'node:sqlite',
        'better-sqlite3',
        '@napi-rs/keyring',
        'drizzle-orm/sqlite-core',
        'fastify',
        '@fastify/websocket',
        'react',
        'electron',
        'proper-lockfile',
        '@playwright/mcp',
        'playwright',
        'playwright-core',
      ],
    ],
    ...['storage', 'pi', 'channel', 'browser'].map((layer): ImportCase => [
      `src/${layer}/consumer.ts`,
      targets(['server', 'desktop', 'cli', 'ui']),
    ]),
    [
      'src/desktop/client.ts',
      [...targets(['server', 'pi', 'browser', 'storage', 'cli']), ...hostPackages],
    ],
    ['src/server/startup.ts', ['electron', 'src/desktop/index.ts']],
    ['src/server/browserRuntime.ts', ['src/domain/sessions/types.ts']],
    [
      'src/server/api/consumer.ts',
      [
        'src/domain/browser/types.ts',
        ...targets(['storage', 'pi', 'browser']),
        'node:fs',
        'fs/promises',
        'better-sqlite3',
        'drizzle-orm',
        '@napi-rs/keyring',
        '@playwright/mcp',
        'playwright',
        'playwright-core',
      ],
    ],
  ];
  const privateCalls: Array<ImportCase> = [
    ['src/server/api/private.ts', ['src/domain/orders/private.ts']],
    ['src/storage/private.ts', ['src/domain/orders/private.ts']],
  ];
  const actual = violations(projectFixture({ ...imports(cases, true), ...imports(privateCalls) }));
  const expected = [...cases, ...privateCalls].flatMap(([source, dependencies]) =>
    dependencies.map((target) => expect.stringContaining(`${source} -> ${target}`)),
  );

  expect(actual).toHaveLength(expected.length);
  expect(actual).toEqual(expect.arrayContaining(expected));
});

test('allows business helpers, injected ports, domain internals, and composition', () => {
  const cases: Array<ImportCase> = [
    ['src/shared/consumer.ts', ['src/shared/types.ts']],
    ['src/ui/consumer.tsx', ['src/ui/index.ts', 'src/shared/types.ts', 'react']],
    [
      'src/domain/orders/consumer.ts',
      [
        'src/domain/orders/private.ts',
        'src/domain/inventory/index.ts',
        'src/shared/types.ts',
        'node:crypto',
        'crypto',
        'ajv',
        'croner',
        'node:path',
      ],
    ],
    ['src/storage/consumer.ts', ['src/domain/orders/index.ts', 'src/channel/index.ts']],
    ['src/pi/consumer.ts', ['src/domain/sessions/index.ts', 'src/storage/index.ts']],
    ['src/channel/consumer.ts', ['src/domain/orders/index.ts', 'src/pi/index.ts']],
    [
      'src/browser/consumer.ts',
      [
        'src/domain/orders/index.ts',
        'src/pi/index.ts',
        '@playwright/mcp',
        'playwright',
        'node:net',
      ],
    ],
    ['src/server/api/frameworks.ts', ['src/domain/sessions/index.ts', 'fastify', 'ws', 'ajv']],
    [
      'src/server/composition.ts',
      [
        'src/domain/orders/index.ts',
        'src/channel/index.ts',
        'src/pi/index.ts',
        'src/browser/index.ts',
        'src/storage/index.ts',
        'src/shared/types.ts',
        'node:fs',
        'better-sqlite3',
      ],
    ],
    [
      'src/desktop/composition.ts',
      ['src/domain/orders/index.ts', 'src/shared/types.ts', 'electron'],
    ],
  ];
  const config = projectFixture({
    ...imports(cases),
    ...imports(
      [
        ['src/server/browserRuntime.ts', ['src/domain/sessions/index.ts']],
        ['src/server/api/browser.ts', ['src/domain/browser/index.ts']],
      ],
      true,
    ),
    'src/cli/consumer.ts': "void import('../server/index.js');",
  });

  expect(violations(config)).toEqual([]);
});

test('finds dependency syntax and resolves aliases, extensions, and indexes without bypasses', () => {
  const syntax: Array<[string, string, boolean]> = [
    ["import '../server/index.ts';", 'src/server/index.ts', true],
    ["import value from '../server/index.js';", 'src/server/index.ts', true],
    ["import * as server from '../server';", 'src/server/index.ts', true],
    ["import type { Port } from '@app/server';", 'src/server/index.ts', false],
    ["import { type Port } from '../server';", 'src/server/index.ts', false],
    ["import { type Port, value } from '../server';", 'src/server/index.ts', true],
    ["export * from '../server/index.js';", 'src/server/index.ts', true],
    ["export type * from '../server';", 'src/server/index.ts', false],
    ["export { type Port } from '../server';", 'src/server/index.ts', false],
    ["export { type Port, value } from '../server';", 'src/server/index.ts', true],
    ["export * as server from '../server';", 'src/server/index.ts', true],
    ["type T = import('@app/server/index.js').Port;", 'src/server/index.ts', false],
    ["type T = typeof import('../server');", 'src/server/index.ts', false],
    ["void import('../server/view.tsx');", 'src/server/view.tsx', true],
    ['void import(`../server`);', 'src/server/index.ts', true],
    ["const value = require('../server');", 'src/server/index.ts', true],
    ["import value = require('../server');", 'src/server/index.ts', true],
    ["import type Port = require('../server');", 'src/server/index.ts', false],
  ];
  const files = Object.fromEntries(
    syntax.map(([code], index) => [`src/ui/syntax${index}.tsx`, code]),
  );
  const graph = readGraph(
    projectFixture(
      {
        ...files,
        'src/domain/orders/consumer.ts':
          "export type { Port } from '@app/domain/inventory/private.js';",
        'src/ui/ignored.ts': 'const path = "../server"; void import(path); // import "missing"',
        'src/ui/styles.ts': "import './styles.css';",
        'src/ui/styles.css': 'body {}',
      },
      { paths: { '@app/*': ['src/*'] } },
    ),
  );

  const syntaxEdges = graph.edges.filter((edge) => edge.source.includes('/syntax'));

  expect(syntaxEdges).toHaveLength(syntax.length);
  expect(syntaxEdges).toEqual(
    expect.arrayContaining(
      syntax.map(([, target, runtime], index) => ({
        source: `src/ui/syntax${index}.tsx`,
        target,
        runtime,
      })),
    ),
  );
  expect(graph.edges.some((edge) => edge.source.endsWith('/ignored.ts'))).toBe(false);
  expect(architectureChecks(graph).flatMap((check) => check.violations)).toHaveLength(
    syntax.length + 1,
  );
  const domainCheck = architectureChecks(graph).find(
    (check) => check.name === 'domain consumers use public root index.ts exports',
  );

  expect(domainCheck?.violations).toEqual([
    expect.stringContaining('src/domain/orders/consumer.ts -> src/domain/inventory/private.ts'),
  ]);
  for (const specifier of [
    './missing',
    '@app/missing',
    './missing.css',
    './empty',
    'src/missing',
  ]) {
    const config = projectFixture(
      {
        'src/ui/broken.ts': `import '${specifier}';`,
        'src/ui/empty/note.txt': 'Not a module.',
      },
      { paths: { '@app/*': ['src/*'] } },
    );

    expect(() => readGraph(config)).toThrow(
      `src/ui/broken.ts -> ${specifier} (unresolved local module)`,
    );
  }
  expect(() => readGraph(projectFixture({}, { defaults: false }))).toThrow(/No (inputs|source)/);
});

test('rejects runtime cycles but allows type-only cycles and mixed cycles with a type-only edge', () => {
  const config = projectFixture({
    'tsconfig.json': JSON.stringify({
      compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler' },
      include: ['src/ui/a.ts', 'src/ui/self.ts'],
    }),
    'src/ui/a.ts': "export { value, type Port } from './b.js';",
    'src/ui/b.ts': "void import('./c');",
    'src/ui/c.ts': "const a = require('./a');",
    'src/ui/self.ts': "import './self';",
  });

  expect(violations(config)).toEqual([
    'runtime file cycles: src/ui/a.ts -> src/ui/b.ts -> src/ui/c.ts -> src/ui/a.ts',
    'runtime file cycles: src/ui/self.ts -> src/ui/self.ts',
  ]);
  const allowed = projectFixture({
    'src/ui/a.ts': "import type { Port } from './b'; export type T = import('./b').Port;",
    'src/ui/b.ts': "export { type T } from './a'; export interface Port {}",
    'src/ui/c.ts': "export * from './d';",
    'src/ui/d.ts': "export type * from './c';",
    'src/ui/e.ts': "import { type Port } from './f';",
    'src/ui/f.ts': "import type T = require('./e'); export interface Port {}",
  });

  expect(violations(allowed)).toEqual([]);
});
