import { defineConfig } from 'vitest/config';

const sandboxSuites = [
  'tests/browser/integratedSecurity.test.ts',
  'tests/browser/sandboxBrowser.test.ts',
  'tests/server/api/browser.test.ts',
];

export default defineConfig({
  test: {
    maxWorkers: 2,
    testTimeout: 10_000,
    hookTimeout: 15_000,
    projects: [
      {
        test: {
          name: 'features',
          // Each test starts a backend and Pi processes; bound CPU use on CI runners.
          maxConcurrency: 1,
          include: ['tests/**/*.test.ts'],
          exclude: ['tests/ui/**', 'tests/electron/**', ...sandboxSuites],
          environment: 'node',
          globalSetup: ['tests/support/buildUi.ts'],
        },
      },
      {
        test: {
          name: 'sandbox',
          maxConcurrency: 1,
          include: sandboxSuites,
          environment: 'node',
          globalSetup: ['tests/support/buildUi.ts'],
        },
      },
      {
        test: {
          name: 'ui',
          include: ['tests/ui/**/*.test.tsx'],
          environment: 'jsdom',
        },
      },
    ],
  },
});
