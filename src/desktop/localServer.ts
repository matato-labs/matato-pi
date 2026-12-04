import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { mkdir, open, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, relative, sep } from 'node:path';
import { promisify } from 'node:util';

import type { MountFolders } from '../shared/desktop.ts';

import { checkDockerProject, stopNewServer } from './dockerProject.ts';

const run = promisify(execFile);
const marker = 'matato-pi:docker-profile-v1\n';

function contains(parent: string, child: string) {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
}

async function checkFolderPaths({ data, pi }: MountFolders) {
  const home = await realpath(homedir());
  if (!isAbsolute(data) || !isAbsolute(pi) || contains(data, home) || contains(pi, home))
    throw new Error('Choose dedicated folders, not your home folder or its parent.');
  if (contains(data, pi) || contains(pi, data))
    throw new Error('Choose separate data and Pi folders. One cannot contain the other.');
}

async function existingFence(path: string) {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      return stat.isFile() && stat.size === marker.length && await file.readFile('utf8') === marker;
    } finally { await file.close(); }
  } catch { return false; }
}

async function fenceLegacyProfile(data: string) {
  const path = `${data}.lock`;
  try {
    const file = await open(path, 'wx', 0o600);
    try {
      await file.writeFile(marker);
    } finally {
      await file.close();
    }
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
    if (await existingFence(path)) return;
    throw new Error(
      'This data folder is locked. Stop the previous server and check its backup. No lock was removed.',
    );
  }
}

async function prepareFolders(folders: MountFolders): Promise<MountFolders> {
  await checkFolderPaths(folders);
  for (const folder of [folders.data, folders.pi])
    await mkdir(folder, { recursive: true, mode: 0o700 });
  const paths = { data: await realpath(folders.data), pi: await realpath(folders.pi) };
  await checkFolderPaths(paths);
  return paths;
}

async function contextHost(env: NodeJS.ProcessEnv) {
  const context = process.env.DOCKER_CONTEXT;
  if (!context && process.env.DOCKER_HOST) return process.env.DOCKER_HOST;
  const args = ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'];
  if (context) args.push('--', context);
  return (await run('docker', args, {env, timeout: 5000})).stdout.trim();
}

async function dockerEnvironment() {
  if (process.platform !== 'linux')
    throw new Error('Managed start requires Docker Engine on Linux. Use a remote server instead.');
  const { PATH, HOME, DOCKER_CONFIG, XDG_RUNTIME_DIR } = process.env;
  const env = { PATH, HOME, DOCKER_CONFIG, XDG_RUNTIME_DIR, COMPOSE_DISABLE_ENV_FILE: '1' };
  try {
    // Resolve once, then pin every command to that socket. Do not follow a context switch.
    const host = await contextHost(env);
    if (!host.startsWith('unix:///')) throw new Error('remote');
    const local = { ...env, DOCKER_HOST: host };
    const info = await run('docker', ['info', '--format', '{{.OSType}}/{{.OperatingSystem}}'], {
      env: local,
      timeout: 8000,
    });
    if (!info.stdout.startsWith('linux/') || /docker desktop/i.test(info.stdout))
      throw new Error('remote');
    return local;
  } catch (error) {
    if (error instanceof Error && error.message === 'remote')
      throw new Error(
        'Managed start needs a native Linux Docker context with a local Unix socket.',
      );
    throw new Error(
      'Docker Engine is unavailable. Start Docker and check your access to its socket, then retry.',
    );
  }
}

export async function startLocalServer(
  folders: MountFolders,
  compose: string,
  origin: string,
  image: string,
) {
  const local = await dockerEnvironment();
  const paths = await prepareFolders(folders);
  const port = new URL(origin).port || '80';
  const previous = await checkDockerProject(local, paths, port);
  const token = previous ?? randomUUID();
  await fenceLegacyProfile(paths.data);
  const env = {
    ...local,
    MATATO_DATA_DIR: paths.data,
    MATATO_PI_DIR: paths.pi,
    MATATO_UID: String(process.getuid!()),
    MATATO_GID: String(process.getgid!()),
    MATATO_SERVER_IMAGE: image,
    MATATO_START_TOKEN: token,
    PORT: port,
  };
  try { await composeUp(compose, env); } catch (error) {
    if (!previous) {
      try { await stopNewServer(local, token); } catch {
        throw new Error('Startup failed and cleanup could not be confirmed. Check the matato-pi project logs and stop its server before retrying.');
      }
    }
    throw error;
  }
}

async function composeUp(compose: string, env: NodeJS.ProcessEnv) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      'docker',
      ['compose', '-p', 'matato-pi', '-f', compose, 'up', '-d', '--wait'],
      {
        cwd: dirname(compose),
        env,
        stdio: 'ignore',
        timeout: 300_000,
      },
    );
    child.once('error', () =>
      reject(new Error('Could not launch Docker Compose. Check the Docker installation.')),
    );
    child.once('close', (code) =>
      code === 0
        ? resolve()
        : reject(
            new Error(
              'Docker Compose did not confirm startup. Check Docker Compose, image access, and the matato-pi project logs. Then retry the connection.',
            ),
          ),
    );
  });
}
