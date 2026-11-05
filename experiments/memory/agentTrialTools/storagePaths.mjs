import { lstatSync } from 'node:fs';
import { isAbsolute, join, parse, resolve } from 'node:path';

function rejectSymlink(path) {
  try {
    if (lstatSync(path).isSymbolicLink()) throw new Error('Storage symlinks are not allowed');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

export function safePath(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0') || path.split('/').includes('..') || resolve(path) === parse(path).root) {
    throw new Error('Invalid storage path: use an absolute non-root path without traversal');
  }
  const absolute = resolve(path);
  let current = parse(absolute).root;
  for (const part of absolute.slice(current.length).split('/').filter(Boolean)) {
    current = join(current, part);
    rejectSymlink(current);
  }
  return absolute;
}
