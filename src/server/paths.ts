import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

function expand(path: string): string {
  if (path === '~') return homedir();
  return resolve(path.startsWith('~/') ? join(homedir(), path.slice(2)) : path);
}

/**
 * Resolve application paths and create private data and session directories.
 * @param options - Optional data, session, and UI directory overrides.
 * @returns Canonical data/session paths and database, media, tools, and UI locations.
 * @throws If directories cannot be created or resolved.
 */
export function applicationPaths(options: {
  dataDirectory?: string;
  sessionDirectory?: string;
  uiDirectory?: string;
}) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const production = process.env.NODE_ENV === 'PROD';
  let data = expand(
    options.dataDirectory ?? join(homedir(), '.config', production ? 'matato-pi' : 'matato-pi-dev'),
  );
  let sessions = expand(
    options.sessionDirectory ??
      (production ? join(homedir(), '.pi', 'agent', 'sessions') : join(data, 'sessions')),
  );
  mkdirSync(data, { recursive: true, mode: 0o700 });
  mkdirSync(sessions, { recursive: true, mode: 0o700 });
  data = realpathSync(data);
  sessions = realpathSync(sessions);

  const memory = join(data, 'memory');
  for (const scope of ['global', 'bots', 'users'])
    mkdirSync(join(memory, scope), { recursive: true, mode: 0o700 });

  const extracted = join(root.replace(/\.asar$/, '.asar.unpacked'), 'dist', 'piPackage');
  const tools = existsSync(extracted) ? extracted : join(root, 'pi-package');
  return {
    data,
    sessions,
    database: join(data, 'matato-pi.sqlite3'),
    media: join(data, 'channelMedia'),
    memory,
    tools,
    ui: options.uiDirectory ?? join(root, 'dist', 'ui'),
  };
}
