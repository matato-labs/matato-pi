import { expect, test } from 'vitest';

import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { PiProcess } from '../src/pi/process.ts';

function livePids(): Array<number> {
  return execFileSync('ps', ['-eo', 'pid=,stat='], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter(([, state]) => !state!.startsWith('Z'))
    .map(([pid]) => Number(pid));
}

test.skipIf(process.platform === 'win32').each(['ready', 'late'])(
  'forced stop cleans detached MCP/browser processes (%s launch) without killing unrelated processes',
  async (launch) => {
    const directory = mkdtempSync(join(tmpdir(), 'matato-pi-detached-'));
    const pidFile = join(directory, 'pids.json');
    const unrelated = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
    });
    let released = false;
    const child = new PiProcess({
      executable: process.execPath,
      args: [resolve('tests/piDetachedFixture.mjs'), launch],
      cwd: process.cwd(),
      environment: { ...process.env, FIXTURE_PIDS: pidFile },
      shutdownGraceMs: launch === 'late' ? 500 : 10,
      onEvent: () => {},
      onExit: () => {
        released = true;
      },
    });
    let pids: Array<number> = [];
    try {
      await child.request({ type: 'get_state' });
      await child.stop();
      pids = JSON.parse(readFileSync(pidFile, 'utf8')) as Array<number>;
      expect(pids).toHaveLength(2);
      expect(pids.filter((pid) => livePids().includes(pid))).toEqual([]);
      expect(released).toBe(true);
      expect(livePids()).toContain(unrelated.pid);
    } finally {
      unrelated.kill('SIGKILL');
      for (const pid of pids) {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          /* Already stopped. */
        }
      }
      await child.stop();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
