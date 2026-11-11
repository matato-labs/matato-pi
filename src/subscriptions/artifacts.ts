import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, mkdir, open, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import { spawnWorker } from './process.ts';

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
      else reject(new Error('Subscription imports must be Node built-ins'));
    });
    child.stdin?.on('error', fail);
    child.stdin?.end(source);
  });
}

async function readScript(path: string): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 65_536) throw new Error('Subscription script exceeds limits');
    const source = Buffer.alloc(65_537);
    let length = 0;
    while (length < source.length) {
      const { bytesRead } = await file.read(source, length, source.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > 65_536) throw new Error('Subscription script exceeds limits');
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

export function createScriptArtifacts(
  workspace: string,
  artifactRoot = join(homedir(), '.local', 'share', 'matato-pi', 'subscriptionArtifacts'),
) {
  return {
    async snapshot(scriptPath: string): Promise<string> {
      const root = await realpath(workspace);
      const requested = resolve(root, scriptPath);
      if (!contained(root, requested) || !requested.endsWith('.mjs'))
        throw new Error('Subscription script must be a workspace .mjs file');
      // shortcut: trusted local directories can still be renamed during open; use OS isolation for hostile writers.
      const path = await realpath(requested);
      if (!contained(root, path)) throw new Error('Subscription script escapes workspace');

      const source = await readScript(path);
      await validate(source);
      await mkdir(artifactRoot, { recursive: true, mode: 0o700 });
      const managed = await realpath(artifactRoot);
      if (contained(root, managed)) throw new Error('Artifacts must be outside workspace');
      return publish(managed, source);
    },
  };
}
