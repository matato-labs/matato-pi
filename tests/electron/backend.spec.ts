import { expect, test } from '@playwright/test';

import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { desktopEnvironment } from './desktopEnvironment.ts';

test('the installed launcher runs the backend without a display using the desktop runtime', async () => {
  const executable = process.env.MATATO_PI_ELECTRON_PATH;
  if (!executable || process.platform === 'win32') {
    test.skip();
    return;
  }
  const home = await mkdtemp(join(tmpdir(), 'matato-pi-backend-'));
  const env = await desktopEnvironment(home);
  delete env.DISPLAY;
  delete env.WAYLAND_DISPLAY;
  const launcher =
    process.platform === 'darwin'
      ? join(dirname(executable), '../Resources/launcher.sh')
      : join(dirname(executable), 'matatoPi');
  if (process.platform === 'linux') {
    const desktop = spawnSync(launcher, [], { env, encoding: 'utf8' });
    expect(desktop.status).toBe(1);
    expect(desktop.stderr).toContain('Run matatoPi backend');
  }
  const child = spawn(launcher, ['backend'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = once(child, 'exit');
  let diagnostics = '';
  child.stderr.on('data', (chunk: Buffer) => {
    diagnostics += chunk.toString();
  });

  try {
    const url = await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error(`Backend startup timed out: ${diagnostics}`)),
        15_000,
      );
      let output = '';
      child.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString();
        const match = output.match(/Matato Pi listening on (http:\/\/127\.0\.0\.1:\d+)/);
        if (match) {
          clearTimeout(timeout);
          resolve(match[1]);
        }
      });
      child.once('exit', (code) => {
        clearTimeout(timeout);
        reject(new Error(`Backend exited ${code}: ${diagnostics}`));
      });
      child.once('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });
    });
    const response = await fetch(`${url}/api/ui/diagnostics`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'running' });
    expect((await fetch(url)).status).toBe(200);
    expect(existsSync(join(home, '.config/matato-pi/matato-pi.sqlite3'))).toBe(true);
    child.kill('SIGTERM');
    expect((await closed)[0]).toBe(0);
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    await closed;
    await rm(home, { recursive: true, force: true });
  }
});
