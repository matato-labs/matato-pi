import { chmod, copyFile, mkdir } from 'node:fs/promises';
import { delimiter, join, resolve } from 'node:path';

/**
 * Installs a fake Pi executable and isolates desktop environment paths.
 * @param directory - Temporary desktop home directory.
 * @returns Environment variables for launching the desktop process.
 */
export async function desktopEnvironment(directory: string): Promise<Record<string, string>> {
  const bin = join(directory, 'bin');

  await mkdir(bin, { recursive: true });

  const executable = join(bin, 'pi');

  await copyFile(resolve('tests/fixtures/piRpc.mjs'), executable);
  await chmod(executable, 0o700);

  const env: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    ),
    HOME: directory,
    USERPROFILE: directory,
    XDG_CONFIG_HOME: join(directory, 'config'),
    XDG_CACHE_HOME: join(directory, 'cache'),
    XDG_DATA_HOME: join(directory, 'data'),
    XDG_RUNTIME_DIR: join(directory, 'runtime'),
    DBUS_SESSION_BUS_ADDRESS: `unix:path=${join(directory, 'missing-bus')}`,
    DBUS_SYSTEM_BUS_ADDRESS: `unix:path=${join(directory, 'missing-system-bus')}`,
    PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
    PORT: '0',
    NODE_ENV: '',
    // These obsolete desktop overrides must never select storage, tools, or the executable.
    MATATO_PI_CONFIG: join(directory, 'ignored-data'),
    PI_CODING_AGENT_SESSION_DIR: join(directory, 'ignored-sessions'),
    MATATO_PI_PACKAGE_ROOT: join(directory, 'ignored-package'),
    MATATO_PI_EXECUTABLE: join(directory, 'ignored-executable'),
    MATATO_PI_SECRETS_KEY: '',
    MATATO_PI_MIGRATE_SECRETS: '',
    OTEL_ENDPOINT: '',
  };

  delete env.ELECTRON_RUN_AS_NODE;

  return env;
}
