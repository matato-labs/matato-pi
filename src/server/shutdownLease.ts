import lockfile from 'proper-lockfile';
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

function syncDirectory(directory: string) {
  if (process.platform === 'win32') return;
  const descriptor = openSync(directory, 'r');
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

export async function acquireApplicationLease(directory: string) {
  const release = await lockfile.lock(directory, { stale: 120_000, update: 10_000, retries: 0 });
  const marker = join(directory, 'shutdownQuarantine.json');
  try {
    if (lstatSync(marker, { throwIfNoEntry: false }))
      throw new Error('Data directory quarantined after unconfirmed shutdown; see docs/desktopRunbook.md');
  } catch (error) {
    await release();
    throw error;
  }
  let record: string | undefined;
  return {
    quarantine() {
      if (!record) {
        const contents = `${JSON.stringify({ version: 1, owner: randomUUID(), pid: process.pid, shutdownStartedAt: new Date().toISOString() })}\n`;
        // Persist before waiting on cleanup: even parent death must not unlock an orphan's transcript.
        writeFileSync(marker, contents, { flag: 'wx', mode: 0o600, flush: true });
        record = contents;
      }
      syncDirectory(directory);
    },
    async release() {
      if (record) {
        if (readFileSync(marker, 'utf8') !== record) throw new Error('Shutdown quarantine ownership changed');
        unlinkSync(marker);
        record = undefined;
        syncDirectory(directory);
      }
      await release();
    },
  };
}
