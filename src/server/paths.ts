import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

function expand(path: string): string {
  if (path === '~') return homedir();
  return resolve(path.startsWith('~/') ? join(homedir(), path.slice(2)) : path);
}

export function applicationPaths(options: {
  dataDirectory?: string;
  sessionDirectory?: string;
  uiDirectory?: string;
  desktop?: boolean;
}) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const data = expand(
    options.dataDirectory ??
      (!options.desktop ? process.env.PI_BOT_CONFIG : undefined) ??
      join(homedir(), '.config', 'pi-bot'),
  );
  const sessions = expand(
    options.sessionDirectory ??
      (!options.desktop ? process.env.PI_CODING_AGENT_SESSION_DIR : undefined) ??
      join(homedir(), '.pi', 'agent', 'sessions'),
  );
  mkdirSync(data, { recursive: true, mode: 0o700 });
  mkdirSync(sessions, { recursive: true, mode: 0o700 });
  const extracted = join(root.replace(/\.asar$/, '.asar.unpacked'), 'dist', 'piPackage');
  const tools =
    (!options.desktop ? process.env.PI_BOT_PACKAGE_ROOT : undefined) ??
    (existsSync(extracted) ? extracted : join(root, 'pi-package'));
  return {
    data: realpathSync(data),
    sessions: realpathSync(sessions),
    database: join(data, 'pi-bot.sqlite3'),
    media: join(data, 'channelMedia'),
    tools,
    ui: options.uiDirectory ?? join(root, 'dist', 'ui'),
  };
}
