import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, mkdir, open, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import { ValidationError } from '../domain/settings/index.ts';

import { spawnWorker } from './process.ts';

class ScriptError extends Error {}

function invalidScript(message: string): ValidationError {
  return new ValidationError({ scriptPath: [message] });
}

function contained(root: string, path: string): boolean {
  const local = relative(root, path);
  return local !== '..' && !local.startsWith(`..${sep}`) && !isAbsolute(local);
}

async function validate(source: Buffer): Promise<void> {
  const child = spawnWorker(['--validate']);
  await new Promise<void>((resolve, reject) => {
    let failed = false;
    const fail = () => {
      if (failed) return;
      failed = true;
      child.kill('SIGKILL');
    };
    const timer = setTimeout(fail, 5000);
    child.on('error', fail);
    // close also confirms cleanup for spawn failures that never emit exit.
    child.once('close', (code) => {
      clearTimeout(timer);
      if (!failed && code === 0) resolve();
      else if (!failed && code === 1)
        reject(invalidScript('Use valid module syntax and only literal Node built-in imports'));
      else reject(new Error('Subscription script validation unavailable'));
    });
    child.stdin?.on('error', fail);
    child.stdin?.end(source);
  });
}

async function readScript(path: string): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new ScriptError('Choose a regular .mjs file');
    if (stat.size > 65_536) throw new ScriptError('Reduce the script to at most 64 KiB');
    const source = Buffer.alloc(65_537);
    let length = 0;
    while (length < source.length) {
      const { bytesRead } = await file.read(source, length, source.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > 65_536) throw new ScriptError('Reduce the script to at most 64 KiB');
    return source.subarray(0, length);
  } finally {
    await file.close();
  }
}

async function publish(managed: string, source: Buffer): Promise<string> {
  const artifact = join(managed, `${createHash('sha256').update(source).digest('hex')}.mjs`);
  const temporary = join(managed, `.${randomUUID()}.mjs`);
  await writeFile(temporary, source, { flag: 'wx', mode: 0o400 });
  try {
    // Publish only a complete snapshot; concurrent snapshots never see partial writes.
    await link(temporary, artifact);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
    if (!(await readScript(artifact)).equals(source))
      throw new Error('Subscription artifact mismatch');
  } finally {
    await rm(temporary, { force: true });
  }
  return artifact;
}

function sourceError(error: Error): Error {
  if (error instanceof ScriptError) return invalidScript(error.message);
  if (
    'code' in error &&
    [
      'ENOENT',
      'ENOTDIR',
      'EACCES',
      'EPERM',
      'ELOOP',
      'ENAMETOOLONG',
      'ERR_INVALID_ARG_VALUE',
    ].includes(String(error.code))
  )
    return invalidScript('Choose an existing, readable .mjs file inside the workspace');
  return error;
}

async function readSource(root: string, scriptPath: string): Promise<Buffer> {
  const requested = resolve(root, scriptPath);
  if (!contained(root, requested) || !requested.endsWith('.mjs'))
    throw invalidScript('Choose a .mjs file inside the workspace');

  try {
    // shortcut: trusted local directories can still be renamed during open; use OS isolation for hostile writers.
    const path = await realpath(requested);
    if (!contained(root, path))
      throw invalidScript('Choose a script that resolves inside the workspace');
    return await readScript(path);
  } catch (error) {
    throw error instanceof Error ? sourceError(error) : error;
  }
}

export function createScriptArtifacts(
  workspace: string,
  artifactRoot = join(homedir(), '.local', 'share', 'matato-pi', 'subscriptionArtifacts'),
) {
  return {
    async snapshot(scriptPath: string): Promise<string> {
      const root = await realpath(workspace);
      const source = await readSource(root, scriptPath);
      await validate(source);
      await mkdir(artifactRoot, { recursive: true, mode: 0o700 });
      const managed = await realpath(artifactRoot);
      if (contained(root, managed)) throw new Error('Artifacts must be outside workspace');
      return publish(managed, source);
    },
  };
}
