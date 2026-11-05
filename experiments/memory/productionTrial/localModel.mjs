import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function assertPortFree(port) {
  const probe = createServer();
  probe.listen(port, '127.0.0.1');
  await once(probe, 'listening');
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
}

export function signalOwnedGroup(pid, signal) {
  if (!pid) return;
  try { process.kill(-pid, signal); }
  catch (error) { if (error.code !== 'ESRCH') throw error; }
}

export async function startLocalModel(options, onOwned) {
  await assertPortFree(options.port);
  const log = createWriteStream(join(options.root, 'model.log'), { flags: 'wx' });
  const child = spawn('bash', [join(options.runtime, 'server.sh')], { cwd: options.runtime, env: { PATH: process.env.PATH, HOME: join(options.root, 'home') }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  const closed = new Promise(resolve => child.once('close', resolve));
  let spawnError;
  child.once('error', error => { spawnError = error; });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  let closing;
  const close = () => closing ??= (async () => {
    try {
      signalOwnedGroup(child.pid, 'SIGTERM');
      await Promise.race([closed, delay(5000, undefined, { ref: false })]);
      // Descendants can hold pipes open after the group leader exits.
      signalOwnedGroup(child.pid, 'SIGKILL');
      await Promise.race([closed, delay(5000, undefined, { ref: false }).then(() => { throw new Error('Owned model process group did not close'); })]);
    } finally { await new Promise(resolve => log.end(resolve)); }
    await assertPortFree(options.port);
  })();
  onOwned?.({ close, pid: child.pid });
  try {
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError;
      assert(child.exitCode === null && child.signalCode === null, 'Owned model exited during startup');
      const response = await fetch(`http://127.0.0.1:${options.port}/health`, { signal: AbortSignal.timeout(1000) }).catch(() => null);
      if (response?.ok) return { close, pid: child.pid };
      await delay(500);
    }
    throw new Error('Owned local model startup timed out');
  } catch (error) { await close(); throw error; }
}
