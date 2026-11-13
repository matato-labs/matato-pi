import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export function createEnvironment(root: string, path: string): NodeJS.ProcessEnv {
  const home = join(root, 'home');
  mkdirSync(home);
  return {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    PI_CODING_AGENT_DIR: join(home, '.pi', 'agent'),
    PATH: path,
    PORT: '0',
    NODE_ENV: 'test',
    OTEL_ENDPOINT: '',
    MATATO_PI_EXTERNAL_ORIGIN: undefined,
    DBUS_SESSION_BUS_ADDRESS: `unix:path=${join(root, 'no-secret-service')}`,
    TZ: 'UTC',
  };
}
