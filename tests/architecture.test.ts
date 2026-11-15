import { resolve } from 'node:path';
import { expect, test } from 'vitest';

import { readGraph } from './support/architecture/graph.ts';
import { architectureChecks } from './support/architecture/rules.ts';

const graph = readGraph(resolve('tsconfig.json'));

for (const { name, violations } of architectureChecks(graph)) {
  test(name, () => {
    expect(violations).toEqual([]);
  });
}
