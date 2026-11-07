import { existsSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, expect, test, vi } from 'vitest';

import { createMediaStore } from '../src/channel/ingress/mediaStore.ts';
import { applicationPaths } from '../src/server/paths.ts';
import { temporaryDirectory } from './storageFixtures.ts';

type OsModule = typeof os;

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<OsModule>()),
  homedir: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test.each([undefined, 'test', 'development', 'production', ''])(
  'non-production mode %s isolates storage despite obsolete environment overrides',
  (mode) => {
    const home = temporaryDirectory();

    vi.mocked(os.homedir).mockReturnValue(home);
    vi.stubEnv('NODE_ENV', mode);
    vi.stubEnv('MATATO_PI_CONFIG', join(home, 'ignored-data'));
    vi.stubEnv('PI_CODING_AGENT_SESSION_DIR', join(home, 'ignored-sessions'));
    vi.stubEnv('MATATO_PI_PACKAGE_ROOT', join(home, 'ignored-package'));

    const paths = applicationPaths({});

    expect(paths.data).toBe(join(home, '.config', 'matato-pi-dev'));
    expect(paths.sessions).toBe(join(paths.data, 'sessions'));
    expect(paths.memory).toBe(join(paths.data, 'memory'));
    for (const scope of ['global', 'bots', 'users'])
      expect(existsSync(join(paths.memory, scope))).toBe(true);
    expect(existsSync(join(home, '.config', 'matato-pi'))).toBe(false);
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

  expect(paths.data).toBe(join(home, '.config', 'matato-pi'));
  expect(paths.sessions).toBe(join(home, '.pi', 'agent', 'sessions'));
  expect(existsSync(join(home, '.config', 'matato-pi-dev'))).toBe(false);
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
    expect(paths.database).toBe(join(paths.data, 'matato-pi.sqlite3'));
    expect(paths.memory).toBe(join(home, 'data', 'memory'));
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
  expect(paths.workspace).toBe(join(paths.data, 'workspace'));
  expect(paths.customPackage).toBe(join(paths.data, 'custom-pi-package'));
  for (const directory of [
    paths.workspace,
    join(paths.customPackage, 'extensions'),
    join(paths.customPackage, 'skills'),
  ])
    expect(statSync(directory).isDirectory()).toBe(true);
  expect(JSON.parse(readFileSync(join(paths.customPackage, 'package.json'), 'utf8'))).toMatchObject(
    {
      private: true,
      pi: { extensions: ['./extensions'], skills: ['./skills'] },
    },
  );

  const manifest = join(paths.customPackage, 'package.json');
  const extension = join(paths.customPackage, 'extensions', 'custom.ts');
  const skill = join(paths.customPackage, 'skills', 'SKILL.md');
  writeFileSync(manifest, '{"name":"user-customized","dependencies":{"example":"1.0.0"}}');
  writeFileSync(extension, '// custom extension');
  writeFileSync(skill, '# Custom skill');

  applicationPaths({ dataDirectory: paths.data, sessionDirectory: paths.sessions });

  expect(readFileSync(manifest, 'utf8')).toContain('user-customized');
  expect(readFileSync(extension, 'utf8')).toBe('// custom extension');
  expect(readFileSync(skill, 'utf8')).toBe('# Custom skill');
});
