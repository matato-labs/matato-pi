import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

function expand(path: string): string {
  if (path === '~') return homedir();
  return resolve(path.startsWith('~/') ? join(homedir(), path.slice(2)) : path);
}

function initializeCustomPackage(customPackage: string) {
  for (const directory of [join(customPackage, 'extensions'), join(customPackage, 'skills')])
    mkdirSync(directory, { recursive: true, mode: 0o700 });
  try {
    writeFileSync(
      join(customPackage, 'package.json'),
      JSON.stringify(
        {
          name: 'matato-pi-custom',
          private: true,
          type: 'module',
          keywords: ['pi-package'],
          pi: { extensions: ['./extensions'], skills: ['./skills'] },
        },
        null,
        2,
      ) + '\n',
      { flag: 'wx', mode: 0o600 },
    );
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
  }
}

/** Resolve the data root before acquiring exclusive ownership of the profile. */
export function dataRoot(directory?: string) {
  const name = process.env.NODE_ENV === 'PROD' ? 'matato-pi' : 'matato-pi-dev';
  const data = expand(directory ?? join(homedir(), '.config', name));
  mkdirSync(data, { recursive: true, mode: 0o700 });
  return realpathSync(data);
}

/**
 * Resolve application paths and create private storage, workspace, and custom package directories.
 * @param options - Optional data, session, and UI directory overrides.
 * @param data - Already resolved root when the caller holds the profile lock.
 * @returns Canonical data/session paths and database, tools, and UI locations.
 * @throws If directories cannot be created or resolved.
 */
export function applicationPaths(
  options: {
    container?: boolean;
    dataDirectory?: string;
    sessionDirectory?: string;
    uiDirectory?: string;
  },
  data = dataRoot(options.dataDirectory),
) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const production = process.env.NODE_ENV === 'PROD';
  let sessions = expand(
    options.sessionDirectory ??
      (production ? join(homedir(), '.pi', 'agent', 'sessions') : join(data, 'sessions')),
  );
  mkdirSync(sessions, { recursive: true, mode: 0o700 });
  sessions = realpathSync(sessions);

  if (options.container) mkdirSync(join(data, 'home'), { recursive: true, mode: 0o700 });

  const memory = join(data, 'memory');
  for (const scope of ['global', 'bots', 'users'])
    mkdirSync(join(memory, scope), { recursive: true, mode: 0o700 });

  const workspace = join(data, 'workspace');
  const customPackage = join(data, 'custom-pi-package');
  mkdirSync(workspace, { recursive: true, mode: 0o700 });
  initializeCustomPackage(customPackage);

  const extracted = join(root.replace(/\.asar$/, '.asar.unpacked'), 'dist', 'piPackage');
  const tools = existsSync(extracted) ? extracted : join(root, 'pi-package');
  return {
    data,
    sessions,
    workspace,
    customPackage,
    database: join(data, 'matato-pi.sqlite3'),
    memory,
    tools,
    ui: options.uiDirectory ?? join(root, 'dist', 'ui'),
  };
}
