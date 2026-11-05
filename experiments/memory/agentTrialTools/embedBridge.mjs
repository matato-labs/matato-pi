import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

// Standalone Pi's embedded Bun cannot resolve the native embedding package tree.
// Keep one local Node worker per vector store; no sockets or remote services.
export function nodeEmbedder() {
  const child = spawn('node', [fileURLToPath(new URL('./embedWorker.mjs', import.meta.url))], {
    env: { ...process.env, MEMORY_OFFLINE: '1' }, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const pending = new Map();
  let sequence = 0;
  let failure;
  const lines = createInterface({ input: child.stdout });

  function fail() {
    failure ??= new Error('Local embedding worker failed; check Node and the existing MiniLM cache');
    for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(failure); }
    pending.clear();
  }

  lines.on('line', line => {
    try {
      const result = JSON.parse(line);
      const request = pending.get(result.id);
      if (!request) return;
      clearTimeout(request.timer);
      pending.delete(result.id);
      if (result.error) request.reject(new Error(result.error)); else request.resolve(result.vectors);
    } catch { fail(); child.kill(); }
  });
  child.on('error', fail);
  child.on('exit', fail);
  child.stdin.on('error', fail);

  return {
    embed(texts) {
      if (failure) return Promise.reject(failure);
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { fail(); child.kill(); }, 120000);
        pending.set(id, { resolve, reject, timer });
        child.stdin.write(`${JSON.stringify({ id, texts })}\n`);
      });
    },
    async dispose() {
      fail();
      lines.close();
      child.stdin.destroy();
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = new Promise(resolve => child.once('exit', resolve));
      child.kill();
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      try { await exited; } finally { clearTimeout(timer); }
    },
  };
}
