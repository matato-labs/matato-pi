import { existsSync } from 'node:fs';
import * as os from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { applicationPaths } from '../src/server/paths.js';
import { temporaryDirectory } from './storageFixtures.js';

type OsModule = typeof os;
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<OsModule>()),
  homedir: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test('desktop uses default storage and bundled tools despite inherited overrides', () => {
  const home = temporaryDirectory();
  vi.mocked(os.homedir).mockReturnValue(home);
  vi.stubEnv('PI_BOT_CONFIG', join(home, 'ignored-data'));
  vi.stubEnv('PI_CODING_AGENT_SESSION_DIR', join(home, 'ignored-sessions'));
  vi.stubEnv('PI_BOT_PACKAGE_ROOT', join(home, 'ignored-package'));
  const paths = applicationPaths({ desktop: true });
  expect(paths.data).toBe(join(home, '.config', 'pi-bot'));
  expect(paths.sessions).toBe(join(home, '.pi', 'agent', 'sessions'));
  expect(paths.tools).toBe(resolve(existsSync(resolve('dist/piPackage')) ? 'dist/piPackage' : 'pi-package'));
  expect(existsSync(join(home, 'ignored-data'))).toBe(false);
  expect(existsSync(join(home, 'ignored-sessions'))).toBe(false);
});

test('web retains environment overrides for storage and tools', () => {
  const home = temporaryDirectory();
  vi.stubEnv('PI_BOT_CONFIG', join(home, 'web-data'));
  vi.stubEnv('PI_CODING_AGENT_SESSION_DIR', join(home, 'web-sessions'));
  vi.stubEnv('PI_BOT_PACKAGE_ROOT', join(home, 'web-package'));
  const paths = applicationPaths({});
  expect(paths.data).toBe(join(home, 'web-data'));
  expect(paths.sessions).toBe(join(home, 'web-sessions'));
  expect(paths.tools).toBe(join(home, 'web-package'));
});
