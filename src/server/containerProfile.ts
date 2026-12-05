import { randomUUID } from 'node:crypto';
import {
  accessSync,
  constants,
  lstatSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

import type { applicationPaths } from './paths.ts';

/** Operator-facing profile errors must not include paths, file contents or credentials. */
export class ProfileError extends Error {}

function mountedDirectory(name: 'MATATO_DATA_DIR' | 'MATATO_PI_DIR') {
  const path = process.env[name];
  if (!path || !isAbsolute(path) || path === '/')
    throw new ProfileError(`${name} must be a canonical absolute profile directory.`);
  try {
    if (realpathSync(path) === path && lstatSync(path).isDirectory()) return path;
  } catch {
    // Do not leak private paths from filesystem errors into container logs.
  }
  throw new ProfileError(`Check that ${name} mounts an existing accessible canonical directory.`);
}

function hasMigrationMarker(data: string) {
  const marker = `${data}.lock`;
  const content = 'matato-pi:docker-profile-v1\n';
  try {
    const stat = lstatSync(marker);
    return (
      stat.isFile() && stat.size === content.length && readFileSync(marker, 'utf8') === content
    );
  } catch {
    return false;
  }
}

/**
 * Require the host profile and its legacy migration fence before touching application data.
 * The old proper-lockfile owner uses mkdir/rmdir on the sibling path. A regular file there
 * blocks that owner even after its stale timeout, without exposing the parent directory.
 */
export function containerProfile() {
  if (process.getuid?.() === 0 || process.getgid?.() === 0)
    throw new ProfileError('Run the server with a non-root UID and GID.');

  const dataDirectory = mountedDirectory('MATATO_DATA_DIR');
  const piDirectory = mountedDirectory('MATATO_PI_DIR');
  if (
    dataDirectory === piDirectory ||
    dataDirectory.startsWith(`${piDirectory}/`) ||
    piDirectory.startsWith(`${dataDirectory}/`)
  )
    throw new ProfileError(
      'Use separate Matato data and Pi directories. One cannot contain the other.',
    );

  if (!hasMigrationMarker(dataDirectory))
    throw new ProfileError(
      'Invalid Docker profile marker. Stop the legacy backend and prepare this profile.',
    );

  process.umask(0o077);
  process.env.HOME = join(dataDirectory, 'home');
  process.env.PI_CODING_AGENT_DIR = join(piDirectory, 'agent');
  return {
    container: true,
    dataDirectory,
    sessionDirectory: join(piDirectory, 'agent', 'sessions'),
  };
}

function checkWrites(directory: string, label: string) {
  const probe = join(directory, `.matato-write-${randomUUID()}`);
  try {
    accessSync(directory, constants.R_OK | constants.X_OK);
    writeFileSync(probe, '1', { flag: 'wx', mode: 0o600 });
    unlinkSync(probe);
  } catch {
    throw new ProfileError(
      `${label} is not accessible and writable. Check the mount and permissions for the configured UID and GID.`,
    );
  }
}

/** Prove the mounted profile can store runtime data before SQLite applies migrations. */
export function checkContainerStorage(paths: ReturnType<typeof applicationPaths>) {
  checkWrites(paths.data, 'Matato data directory');
  checkWrites(paths.workspace, 'Workspace directory');
  checkWrites(process.env.PI_CODING_AGENT_DIR ?? dirname(paths.sessions), 'Pi agent directory');
  checkWrites(paths.sessions, 'Pi sessions directory');
  checkWrites(join(paths.data, 'home'), 'Server home directory');
  checkWrites(join(paths.data, 'logs'), 'Server log directory');
  for (const scope of ['global', 'bots', 'users'])
    checkWrites(join(paths.memory, scope), 'Memory directory');
  for (const directory of ['extensions', 'skills'])
    checkWrites(join(paths.customPackage, directory), 'Custom Pi package directory');
}
