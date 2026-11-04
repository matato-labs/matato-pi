import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const execute = promisify(execFile);

/** Signal a group; macOS can report EPERM for an already-empty process group. */
export async function signalProcessGroup(group: number, signal: NodeJS.Signals): Promise<void> {
  try {
    process.kill(-group, signal);
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error)) throw error;
    if (error.code === 'ESRCH') return;
    if (error.code !== 'EPERM') throw error;

    // Never treat a permission error as success while live group members remain.
    const { stdout } = await execute('ps', ['-axo', 'pgid=,stat=']);
    const live = stdout.split('\n').some((line) => {
      const [pgid, state] = line.trim().split(/\s+/);
      return Number(pgid) === group && !state?.startsWith('Z');
    });

    if (live) throw error;
  }
}

async function killProcess(entry: { pid: number; group: number }): Promise<void> {
  if (entry.pid === entry.group) return signalProcessGroup(entry.group, 'SIGKILL');

  try {
    process.kill(entry.pid, 'SIGKILL');
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ESRCH') throw error;
  }
}

/** An inherited marker preserves ownership across detached groups and parent exit. */
export class ProcessOwnership {
  readonly environment = { MATATO_PI_PROCESS_OWNER_ID: randomUUID() };

  private async liveProcesses(): Promise<Array<{ pid: number; group: number }>> {
    // BSD ps options work on Linux and macOS. Never log the environment-bearing output.
    const { stdout } = await execute('ps', ['axeww', '-o', 'pid=,pgid=,stat=,command='], {
      maxBuffer: 16 * 1024 * 1024,
    });
    const owner = this.environment.MATATO_PI_PROCESS_OWNER_ID;
    const marker = `MATATO_PI_PROCESS_OWNER_ID=${owner}`;
    // Chromium can clear its environment, but its dedicated profile path retains ownership.
    const profile = `matato-pi-browser-${owner}-`;
    return stdout
      .split('\n')
      .filter((line) => line.split(/\s+/).includes(marker) || line.includes(profile))
      .map((line) => line.trim().split(/\s+/))
      .filter(([, , state]) => !state!.startsWith('Z'))
      .map(([pid, group]) => ({ pid: Number(pid), group: Number(group) }));
  }

  async cleanArtifacts(): Promise<void> {
    const prefix = `matato-pi-browser-${this.environment.MATATO_PI_PROCESS_OWNER_ID}-`;
    const directories = (await readdir(tmpdir())).filter((name) => name.startsWith(prefix));
    await Promise.all(
      directories.map((name) => rm(join(tmpdir(), name), { recursive: true, force: true })),
    );
  }

  async kill(): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt++) {
      const owned = await this.liveProcesses();
      if (!owned.length) return;
      await Promise.all(owned.map(killProcess));
      await delay(20);
    }
    throw new Error('Owned MCP/browser processes did not stop');
  }
}
