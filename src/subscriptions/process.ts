import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

function workerPath(): string {
  const development = fileURLToPath(new URL('./worker.mjs', import.meta.url));
  if (existsSync(development)) return development;
  return fileURLToPath(new URL('../piPackage/subscriptionWorker.js', import.meta.url)).replace(
    /\.asar([/\\])/,
    '.asar.unpacked$1',
  );
}

export function spawnWorker(args: Array<string> = []) {
  const env: NodeJS.ProcessEnv = { ELECTRON_RUN_AS_NODE: '1' };
  // Do not inherit HOME, NODE_OPTIONS, proxy credentials, or application tokens.
  for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP'])
    if (process.env[key]) env[key] = process.env[key];
  return spawn(process.execPath, [workerPath(), ...args], {
    env,
    // Do not inherit the application workspace as a working directory.
    cwd: process.platform === 'win32' ? env.SystemRoot : '/',
    // Script output is discarded by the OS, never buffered or used as protocol.
    stdio: ['pipe', 'ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });
}
