import { expect, test } from 'vitest';

import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';

import { PiProcess } from '../src/pi/process.js';

test.skipIf(!process.env.MATATO_PI_BROWSER_EXECUTABLE || process.platform === 'win32')(
  'forced PiProcess stop cleans the real production MCP server and headed browser',
  async () => {
    let released = false;
    const child = new PiProcess({
      executable: process.execPath,
      args: [
        '--experimental-strip-types',
        resolve('pi-package/tests/browserSmoke.ts'),
        '--stop-fixture',
      ],
      cwd: resolve('pi-package'),
      environment: process.env,
      shutdownGraceMs: 50,
      onEvent: () => {},
      onExit: () => {
        released = true;
      },
    });
    try {
      const response = await child.request({ type: 'get_state' });
      const { pids, owner } = JSON.parse(response.data!.sessionId!) as {
        pids: Array<number>;
        owner: string;
      };
      const profiles = () =>
        readdirSync(tmpdir()).filter((name) => name.startsWith(`matato-pi-browser-${owner}-`));
      expect(profiles()).toHaveLength(1);
      expect(pids.length).toBeGreaterThan(2);
      await child.stop();
      const live = execFileSync('ps', ['-eo', 'pid=,stat='], { encoding: 'utf8' })
        .trim()
        .split('\n')
        .map((line) => line.trim().split(/\s+/))
        .filter(([, state]) => !state!.startsWith('Z'))
        .map(([pid]) => Number(pid));
      expect(pids.filter((pid) => live.includes(pid))).toEqual([]);
      expect(released).toBe(true);
      expect(profiles()).toEqual([]);
    } finally {
      await child.stop();
    }
  },
  30000,
);
