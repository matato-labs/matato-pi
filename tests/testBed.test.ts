import { expect, test, vi } from 'vitest';

import { createTestBed } from './support/testBed.ts';

const { startupError, cleanupError, stop } = vi.hoisted(() => ({
  startupError: new Error('CLI startup timed out'),
  cleanupError: new Error('CLI shutdown failed'),
  stop: vi.fn(),
}));

vi.mock('./support/cli.ts', () => ({
  listeningUrl: vi.fn().mockRejectedValue(startupError),
  runCli: () => ({ child: { exitCode: 1, signalCode: null }, stop }),
}));

test('startup failure remains visible when cleanup succeeds', async () => {
  stop.mockResolvedValueOnce(undefined);

  await expect(createTestBed()).rejects.toBe(startupError);
});

test('startup and cleanup failures remain visible together', async () => {
  stop.mockRejectedValueOnce(cleanupError);

  await expect(createTestBed()).rejects.toMatchObject({
    name: 'AggregateError',
    errors: [startupError, cleanupError],
  });
});
