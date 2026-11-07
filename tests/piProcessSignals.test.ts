import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, test, vi } from 'vitest';

import { signalProcessGroup } from '../src/pi/processOwnership.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const absentGroup = 2_147_483_647;

test.skipIf(process.platform === 'win32')(
  'EPERM confirms an empty group before accepting termination',
  async () => {
    const denied = Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw denied;
    });

    await expect(signalProcessGroup(absentGroup, 'SIGKILL')).resolves.toBeUndefined();
    expect(kill).toHaveBeenCalledWith(-absentGroup, 'SIGKILL');
  },
);

test.skipIf(process.platform === 'win32')(
  'EPERM accepts a zombie-only group even when other groups have live members',
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'pi-process-signals-'));

    try {
      await writeFile(
        join(directory, 'ps'),
        `#!/bin/sh\nprintf '  123 S\\n  ${absentGroup} Z\\n  ${absentGroup} Z+\\n  456 R+\\n'\n`,
        { mode: 0o755 },
      );
      vi.stubEnv('PATH', directory);
      const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
        throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
      });

      await expect(signalProcessGroup(absentGroup, 'SIGKILL')).resolves.toBeUndefined();
      expect(kill).toHaveBeenCalledWith(-absentGroup, 'SIGKILL');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === 'win32')(
  'EPERM for a live group preserves the shutdown failure',
  async () => {
    const group = Number(
      execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], {
        encoding: 'utf8',
      }).trim(),
    );
    const denied = Object.assign(new Error('kill EPERM'), { code: 'EPERM' });

    expect(group).toBeGreaterThan(0);
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw denied;
    });

    await expect(signalProcessGroup(group, 'SIGTERM')).rejects.toBe(denied);
  },
);

test.skipIf(process.platform === 'win32')(
  'EPERM fails closed when process inspection is unavailable',
  async () => {
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
    });
    vi.stubEnv('PATH', '');

    await expect(signalProcessGroup(absentGroup, 'SIGKILL')).rejects.toMatchObject({
      code: 'ENOENT',
    });
  },
);

test('ESRCH accepts a missing group and other signal errors remain failures', async () => {
  const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error('missing'), { code: 'ESRCH' });
  });

  await expect(signalProcessGroup(absentGroup, 'SIGKILL')).resolves.toBeUndefined();

  const error = Object.assign(new Error('invalid signal'), { code: 'EINVAL' });

  kill.mockImplementation(() => {
    throw error;
  });

  await expect(signalProcessGroup(absentGroup, 'SIGKILL')).rejects.toBe(error);
});
