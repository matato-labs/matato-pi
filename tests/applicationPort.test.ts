import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import { afterEach, expect, test, vi } from 'vitest';

import { startApplication } from '../src/server/bootstrap.js';
import { temporaryDirectory } from './storageFixtures.js';

const packageInfo = vi.hoisted(() => ({ version: '0.2.0' }));
const listener = vi.hoisted(() => ({ server: undefined as FastifyInstance | undefined }));

vi.mock('../package.json', () => ({ default: packageInfo }));

type FastifyModule = typeof import('fastify');

vi.mock('fastify', async (importOriginal) => {
  const original = await importOriginal<FastifyModule>();

  return {
    ...original,
    default: (options: FastifyServerOptions) => {
      const server = original.default(options);

      vi.spyOn(server, 'listen').mockImplementation(() =>
        Promise.resolve('http://127.0.0.1:12345'),
      );
      listener.server = server;
      return server;
    },
  };
});

afterEach(() => {
  packageInfo.version = '0.2.0';
  vi.restoreAllMocks();
});

test.each([
  { version: '0.2.0', port: undefined, expected: 4000 },
  { version: '0.2.0-nightly.20261105.123', port: undefined, expected: 4001 },
  { version: '0.2.0', port: 4123, expected: 4123 },
  { version: '0.2.0-nightly.20261105.123', port: 4123, expected: 4123 },
  { version: '0.2.0', port: 0, expected: 0 },
  { version: '0.2.0-nightly.20261105.123', port: 0, expected: 0 },
])(
  '$version uses port $expected when the override is $port',
  async ({ version, port, expected }) => {
    const directory = temporaryDirectory();

    packageInfo.version = version;
    writeFileSync(join(directory, 'index.html'), '<html><body>Fixture UI</body></html>');

    const backend = await startApplication({
      dataDirectory: directory,
      sessionDirectory: join(directory, 'sessions'),
      uiDirectory: directory,
      startWorkers: false,
      telemetryEndpoint: '',
      encryptionKey: Buffer.alloc(32, 7).toString('base64'),
      port,
    });

    try {
      expect(listener.server?.listen).toHaveBeenCalledExactlyOnceWith({
        host: '127.0.0.1',
        port: expected,
      });
      expect(backend.url).toBe('http://127.0.0.1:12345');
    } finally {
      await backend.close();
    }
  },
);
