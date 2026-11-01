import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const execute = promisify(execFile);

function killProcess(entry: { pid: number; group: number }): void {
  try {
    process.kill(entry.pid === entry.group ? -entry.group : entry.pid, 'SIGKILL');
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ESRCH') throw error;
  }
}

/** An inherited marker preserves ownership across detached groups and parent exit. */
export class ProcessOwnership {
  readonly environment = { PI_BOT_PROCESS_OWNER_ID: randomUUID() };

  private async liveProcesses(): Promise<Array<{ pid: number; group: number }>> {
    // BSD ps options work on Linux and macOS. Never log the environment-bearing output.
    const { stdout } = await execute('ps', ['axeww', '-o', 'pid=,pgid=,stat=,command='], {
      maxBuffer: 16 * 1024 * 1024,
    });
    const owner = this.environment.PI_BOT_PROCESS_OWNER_ID;
    const marker = `PI_BOT_PROCESS_OWNER_ID=${owner}`;
    // Chromium can clear its environment, but its dedicated profile path retains ownership.
    const profile = `pi-bot-browser-${owner}-`;
    return stdout
      .split('\n')
      .filter((line) => line.split(/\s+/).includes(marker) || line.includes(profile))
      .map((line) => line.trim().split(/\s+/))
      .filter(([, , state]) => !state!.startsWith('Z'))
      .map(([pid, group]) => ({ pid: Number(pid), group: Number(group) }));
  }

  async cleanArtifacts(): Promise<void> {
    const prefix = `pi-bot-browser-${this.environment.PI_BOT_PROCESS_OWNER_ID}-`;
    const directories = (await readdir(tmpdir())).filter((name) => name.startsWith(prefix));
    await Promise.all(
      directories.map((name) => rm(join(tmpdir(), name), { recursive: true, force: true })),
    );
  }

  async kill(): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt++) {
      const owned = await this.liveProcesses();
      if (!owned.length) return;
      owned.forEach(killProcess);
      await delay(20);
    }
    throw new Error('Owned MCP/browser processes did not stop');
  }
}
