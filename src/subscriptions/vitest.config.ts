import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/subscriptions/**/*.test.ts'],
    testTimeout: 15_000,
  },
});
