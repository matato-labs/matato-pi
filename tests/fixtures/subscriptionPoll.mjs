// TEST DATA only. Poll a local file; never contact a feed service or an AI provider.
import { appendFile, readFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';

export async function run({ signal, checkpoint, config, emit }) {
  const log = (entry) =>
    appendFile(config.logPath, JSON.stringify({ pid: process.pid, ...entry }) + '\n');
  let cursor = Number(checkpoint ?? 0);
  await log({ type: 'start', checkpoint });

  async function catchUp() {
    const feed = JSON.parse(await readFile(config.feedPath, 'utf8'));
    for (const event of feed.filter((item) => item.sequence > cursor)) {
      if (signal.aborted) break;
      await emit({
        id: `test-data-${event.sequence}`,
        text: event.text,
        checkpoint: String(event.sequence),
      });
      cursor = event.sequence;
      // Evidence is written only after the real worker receives its durable ack.
      await log({ type: 'ack', checkpoint: String(cursor) });
    }
  }

  try {
    while (!signal.aborted) {
      await catchUp();
      await log({ type: 'poll', checkpoint: String(cursor) });
      await setTimeout(40, undefined, { signal }).catch((error) => {
        if (error.name !== 'AbortError') throw error;
      });
    }
  } finally {
    try {
      await emit({
        id: 'stale-callback',
        text: 'TEST DATA: must never reach a bot',
        checkpoint: '999',
      });
      await log({ type: 'stale-accepted' });
    } catch {
      await log({ type: 'stale-rejected' });
    }
    await log({ type: 'stop' });
  }
}
