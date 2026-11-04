import { existsSync, symlinkSync } from 'node:fs';
import * as os from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, expect, test, vi } from 'vitest';

import { createMediaStore } from '../src/channel/ingress/mediaStore.js';
import { applicationPaths } from '../src/server/paths.js';
import { temporaryDirectory } from './storageFixtures.js';

const packageInfo = vi.hoisted(() => ({ version: '0.2.0' }));

vi.mock('../package.json', () => ({ default: packageInfo }));

type OsModule = typeof os;

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<OsModule>()),
  homedir: vi.fn(),
}));

afterEach(() => {
  packageInfo.version = '0.2.0';
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test.each([undefined, 'test', 'development', 'production', ''])(
  'non-production mode %s isolates storage despite obsolete environment overrides',
  (mode) => {
    const home = temporaryDirectory();

    vi.mocked(os.homedir).mockReturnValue(home);
    vi.stubEnv('NODE_ENV', mode);
    vi.stubEnv('PI_BOT_CONFIG', join(home, 'ignored-data'));
    vi.stubEnv('PI_CODING_AGENT_SESSION_DIR', join(home, 'ignored-sessions'));
    vi.stubEnv('PI_BOT_PACKAGE_ROOT', join(home, 'ignored-package'));

    const paths = applicationPaths({});

    expect(paths.data).toBe(join(home, '.config', 'pi-bot-dev'));
    expect(paths.sessions).toBe(join(paths.data, 'sessions'));
    expect(existsSync(join(home, '.config', 'pi-bot'))).toBe(false);
    expect(existsSync(join(home, '.pi'))).toBe(false);
    expect(paths.tools).toBe(
      resolve(existsSync(resolve('dist/piPackage')) ? 'dist/piPackage' : 'pi-package'),
    );
    expect(existsSync(join(home, 'ignored-data'))).toBe(false);
    expect(existsSync(join(home, 'ignored-sessions'))).toBe(false);
  },
);

test('only PROD mode selects the existing production data and transcript directories', () => {
  const home = temporaryDirectory();

  vi.mocked(os.homedir).mockReturnValue(home);
  vi.stubEnv('NODE_ENV', 'PROD');

  const paths = applicationPaths({});

  expect(paths.data).toBe(join(home, '.config', 'pi-bot'));
  expect(paths.sessions).toBe(join(home, '.pi', 'agent', 'sessions'));
  expect(existsSync(join(home, '.config', 'pi-bot-dev'))).toBe(false);
});

test('nightly production isolates data and sessions without a release environment', () => {
  const home = temporaryDirectory();

  packageInfo.version = '0.2.0-nightly.20261105.123';
  vi.mocked(os.homedir).mockReturnValue(home);
  vi.stubEnv('NODE_ENV', 'PROD');

  const paths = applicationPaths({});

  expect(paths.data).toBe(join(home, '.config', 'pi-bot-nightly'));
  expect(paths.sessions).toBe(join(paths.data, 'sessions'));
  expect(existsSync(join(home, '.config', 'pi-bot'))).toBe(false);
  expect(existsSync(join(home, '.pi'))).toBe(false);
});

test('nightly development keeps the existing development directories', () => {
  const home = temporaryDirectory();

  packageInfo.version = '0.2.0-nightly.20261105.123';
  vi.mocked(os.homedir).mockReturnValue(home);
  vi.stubEnv('NODE_ENV', 'development');

  const paths = applicationPaths({});

  expect(paths.data).toBe(join(home, '.config', 'pi-bot-dev'));
  expect(paths.sessions).toBe(join(paths.data, 'sessions'));
  expect(existsSync(join(home, '.config', 'pi-bot-nightly'))).toBe(false);
});

test('nightly production respects data and session overrides', () => {
  const home = temporaryDirectory();

  packageInfo.version = '0.2.0-nightly.20261105.123';
  vi.mocked(os.homedir).mockReturnValue(home);
  vi.stubEnv('NODE_ENV', 'PROD');

  const defaults = applicationPaths({ dataDirectory: '~/custom-data' });
  const explicit = applicationPaths({
    dataDirectory: '~/custom-data',
    sessionDirectory: '~/custom-sessions',
    uiDirectory: join(home, 'custom-ui'),
  });

  expect(defaults.sessions).toBe(join(home, 'custom-data', 'sessions'));
  expect(explicit.data).toBe(join(home, 'custom-data'));
  expect(explicit.sessions).toBe(join(home, 'custom-sessions'));
  expect(explicit.ui).toBe(join(home, 'custom-ui'));
  expect(existsSync(join(home, '.config'))).toBe(false);
  expect(existsSync(join(home, '.pi'))).toBe(false);
});

test.skipIf(process.platform === 'win32')(
  'canonical data paths keep media usable through an alias',
  () => {
    const home = temporaryDirectory();
    const alias = join(home, 'alias');

    symlinkSync(home, alias, 'dir');

    const paths = applicationPaths({
      dataDirectory: join(alias, 'data'),
      sessionDirectory: join(alias, 'sessions'),
    });
    const store = createMediaStore(paths.media);
    const artifact = store.admit(Buffer.from('private'), () => {});

    expect(paths.data).toBe(join(home, 'data'));
    expect(paths.sessions).toBe(join(home, 'sessions'));
    expect(paths.database).toBe(join(paths.data, 'pi-bot.sqlite3'));
    expect(store.localPath(artifact.id)).toBe(join(paths.data, 'channelMedia', artifact.id));
    expect(store.read(artifact.id).data.toString()).toBe('private');
  },
);

test('internal path injection keeps tests isolated from user data', () => {
  const home = temporaryDirectory();
  const paths = applicationPaths({
    dataDirectory: join(home, 'data'),
    sessionDirectory: join(home, 'sessions'),
  });

  expect(paths.data).toBe(join(home, 'data'));
  expect(paths.sessions).toBe(join(home, 'sessions'));
});
