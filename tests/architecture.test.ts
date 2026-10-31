import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { architectureRules } from './architectureRules.js';

for (const { name, rule } of architectureRules(resolve('tsconfig.json'))) {
  test(
    name,
    async () => {
      expect(await rule.check()).toEqual([]);
    },
    60_000,
  );
}
