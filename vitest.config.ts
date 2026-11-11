import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx', 'src/subscriptions/**/*.test.ts'],
    exclude: ['tests/electron/**'],
    testTimeout: 15_000,
  },
});
