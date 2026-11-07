import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { architectureRules } from './architectureRules.ts';

type ImportCase = [source: string, targets: Array<string>];

const backendFolders = ['domain', 'storage', 'pi', 'channel', 'server', 'desktop', 'cli'];
const outerFolders = ['storage', 'pi', 'channel', 'server', 'desktop', 'cli', 'ui'];
const forbiddenImports: Array<ImportCase> = [
  ['src/ui/consumer.ts', backendFolders.map((folder) => `src/${folder}/target.ts`)],
  [
    'src/domain/orders/consumer.ts',
    [
      ...outerFolders.map((folder) => `src/${folder}/target.ts`),
      'src/domain/inventory/private.ts',
      'src/domain/inventory/nested/index.ts',
    ],
  ],
  ...['storage', 'pi', 'channel'].map((folder): ImportCase => [
    `src/${folder}/consumer.ts`,
    ['server', 'desktop', 'cli', 'ui'].map((target) => `src/${target}/target.ts`),
  ]),
  ...['api', 'webhooks'].map((folder): ImportCase => [
    `src/server/${folder}/consumer.ts`,
    ['src/storage/target.ts', 'src/pi/target.ts'],
  ]),
];
const allowedImports: Array<ImportCase> = [
  ['src/ui/consumer.ts', ['src/ui/helper.ts', 'src/shared/types.ts']],
  [
    'src/domain/orders/consumer.ts',
    ['src/domain/orders/private.ts', 'src/domain/inventory/index.ts', 'src/shared/types.ts'],
  ],
  ['src/storage/consumer.ts', ['src/domain/orders/index.ts', 'src/shared/types.ts']],
  ['src/pi/consumer.ts', ['src/domain/orders/index.ts', 'src/storage/target.ts']],
  ['src/channel/consumer.ts', ['src/domain/orders/index.ts', 'src/pi/target.ts']],
  ['src/server/api/consumer.ts', ['src/domain/orders/index.ts', 'src/shared/types.ts']],
  ['src/server/webhooks/consumer.ts', ['src/domain/orders/index.ts']],
];
const roots: Array<string> = [];

function projectFixture(imports: Array<ImportCase>, extension: string) {
  const root = mkdtempSync(join(tmpdir(), 'matato-pi-architecture-'));
  roots.push(root);
  mkdirSync(join(root, 'src/domain'), { recursive: true });

  function writeFile(path: string, content: string) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }

  writeFile('tsconfig.json', JSON.stringify({ compilerOptions: {}, include: ['src'] }));

  for (const [source, targets] of imports) {
    const declarations = targets.map((target) => {
      writeFile(target, 'export const value = 1;');
      const specifier = `./${relative(dirname(source), target).replace(/\.ts$/, extension)}`;

      return `import '${specifier}';`;
    });

    writeFile(source, declarations.join('\n'));
  }

  return join(root, 'tsconfig.json');
}

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

test.each(['.ts', '.js'])(
  'rejects every forbidden folder dependency through %s imports',
  async (extension) => {
    const rules = architectureRules(projectFixture(forbiddenImports, extension));
    const violations = (await Promise.all(rules.map(({ rule }) => rule.check()))).flat();
    const expected = forbiddenImports.flatMap(([source, targets]) =>
      targets.map((target) =>
        expect.objectContaining({
          dependency: expect.objectContaining({ sourceLabel: source, targetLabel: target }),
        }),
      ),
    );

    expect(violations).toHaveLength(expected.length);
    expect(violations).toEqual(expect.arrayContaining(expected));
  },
  60_000,
);

test('rejects backend dependencies through .tsx imports', async () => {
  const rules = architectureRules(
    projectFixture([['src/ui/consumer.tsx', ['src/server/target.tsx']]], '.tsx'),
  );
  const violations = (await Promise.all(rules.map(({ rule }) => rule.check()))).flat();

  expect(violations).toEqual([
    expect.objectContaining({
      dependency: expect.objectContaining({
        sourceLabel: 'src/ui/consumer.tsx',
        targetLabel: 'src/server/target.tsx',
      }),
    }),
  ]);
});

test.each(['.ts', '.js'])(
  'allows same-domain internals, other domains public exports, and permitted layers through %s imports',
  async (extension) => {
    const rules = architectureRules(projectFixture(allowedImports, extension));

    for (const { name, rule } of rules) {
      expect(await rule.check(), name).toEqual([]);
    }
  },
  60_000,
);
