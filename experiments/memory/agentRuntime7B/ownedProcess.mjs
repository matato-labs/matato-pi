import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

export async function assertPortFree() {
  const probe = createServer();
  await new Promise((accept, reject) => {
    probe.once('error', reject);
    probe.listen({ host: '0.0.0.0', port: 18083, exclusive: true }, accept);
  });
  await new Promise((accept, reject) => probe.close(error => error ? reject(error) : accept()));
}

export function launch(command, args, logs) {
  const stdout = openSync(logs.stdout, 'w');
  const stderr = openSync(logs.stderr, 'w');
  let child;
  try {
    child = spawn(command, args, { detached: true, stdio: ['ignore', stdout, stderr] });
  } finally {
    closeSync(stdout);
    closeSync(stderr);
  }
  const owned = { child, status: null, error: null };
  child.on('error', error => { owned.error = error; });
  owned.done = new Promise(accept => child.once('close', (code, signal) => {
    owned.status = { code, signal };
    accept(owned.status);
  }));
  return owned;
}

function killGroup(owned, signal) {
  if (!owned.child.pid) return;
  try {
    process.kill(-owned.child.pid, signal);
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

export async function stop(owned) {
  if (!owned) return;
  killGroup(owned, 'SIGTERM');
  const timer = setTimeout(() => killGroup(owned, 'SIGKILL'), 5000);
  try {
    await owned.done;
  } finally {
    clearTimeout(timer);
  }
}

export async function waitPi(owned, signal) {
  let timer;
  let onAbort;
  try {
    return await Promise.race([
      owned.done,
      new Promise((accept, reject) => {
        timer = setTimeout(() => reject(new Error('Pi exceeded 240 seconds')), 240_000);
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
      }),
    ]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

export async function request(path, signal) {
  const response = await fetch(`http://127.0.0.1:18083${path}`, {
    headers: { Authorization: 'Bearer local-only-no-secret' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]),
  });
  assert.equal(response.status, 200, `${path}: HTTP ${response.status}`);
  return response.json();
}

export async function waitHealthy(server, signal) {
  const deadline = Date.now() + 120_000;
  let lastError;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    assert(!server.status && !server.error, 'Owned server exited before health check');
    try {
      return await request('/health', signal);
    } catch (error) {
      lastError = error;
    }
    await sleep(250, null, { signal });
  }
  throw new Error(`Server health exceeded 120 seconds: ${lastError?.message}`);
}
