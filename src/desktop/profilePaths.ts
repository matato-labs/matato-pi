import { mkdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import type { MountFolders } from '../shared/desktop.ts';

function contains(parent: string, child: string) {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`);
}

function overlaps(a: string, b: string) {
  return contains(a, b) || contains(b, a);
}

// Resolve existing symlink ancestors even for the first run, before creating anything.
async function canonical(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    return join(await canonical(dirname(path)), basename(path));
  }
}

async function protectedPaths(install: string, userData: string) {
  const home = homedir();
  const data = process.env.XDG_DATA_HOME || join(home, '.local', 'share');
  return Promise.all(
    [
      install,
      userData,
      dirname(process.execPath),
      join(data, 'matato-pi-desktop'),
      join(data, 'applications'),
      join(data, 'icons'),
      join(home, '.local', 'bin'),
    ].map((path) => canonical(resolve(path))),
  );
}

async function ensureDirectory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if ((await realpath(path)) !== path)
    throw new Error('Folder location changed. Choose the folder again.');
}

export async function prepareFolders(
  selected: MountFolders,
  install: string,
  userData: string,
): Promise<MountFolders> {
  if (!isAbsolute(selected.data) || !isAbsolute(selected.pi))
    throw new Error('Choose absolute folder paths.');
  const data = await canonical(resolve(selected.data));
  const pi = await canonical(resolve(selected.pi));
  const home = await realpath(homedir());
  if (contains(data, home) || contains(pi, home))
    throw new Error('Choose dedicated folders, not your home folder or its parent.');
  if (overlaps(data, pi))
    throw new Error('Choose separate data and Pi folders. One cannot contain the other.');
  const protectedRoots = await protectedPaths(install, userData);
  if (protectedRoots.some((path) => overlaps(path, data) || overlaps(path, pi)))
    throw new Error(
      'Choose folders outside the Desktop installation, settings, and launcher folders.',
    );
  await ensureDirectory(data);
  await ensureDirectory(pi);
  return { data, pi };
}
