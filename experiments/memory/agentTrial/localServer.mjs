import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function startLocalModel(logPath) {
  const probe = createServer();
  probe.listen(18081, '127.0.0.1');
  await once(probe, 'listening');
  await new Promise(resolve => probe.close(resolve));
  const runtime = fileURLToPath(new URL('../agentRuntime/', import.meta.url));
  const log = createWriteStream(logPath);
  const child = spawn('bash', [join(runtime, 'server.sh')], { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });

  async function close() {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close');
      child.kill('SIGTERM');
      await Promise.race([closed, delay(5000)]);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await closed;
    }
    log.end();
  }

  try {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      assert.equal(child.exitCode, null, 'Owned local model exited during startup');
      assert.equal(child.signalCode, null, 'Owned local model was killed during startup');
      const response = await fetch('http://127.0.0.1:18081/health', { signal: AbortSignal.timeout(1000) }).catch(() => null);
      if (response?.ok) return { close, pid: child.pid };
      await delay(500);
    }
    throw new Error('Local model did not start within 60 seconds');
  } catch (error) {
    await close();
    throw error;
  }
}
