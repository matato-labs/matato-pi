import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

// Model Pi -> detached MCP -> detached Chromium, all ignoring graceful termination.
if (process.argv[2] === 'browser') {
  process.on('SIGTERM', () => {});
  setInterval(() => {}, 1000);
  process.send?.(process.pid);
} else if (process.argv[2] === 'mcp') {
  process.on('SIGTERM', () => {});
  const browser = spawn(process.execPath, [import.meta.filename, 'browser'], {
    detached: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  browser.on('message', (pid) => process.send?.([process.pid, pid]));
  setInterval(() => {}, 1000);
} else {
  process.on('SIGTERM', () => {});
  function startMcp() {
    const mcp = spawn(process.execPath, [import.meta.filename, 'mcp'], {
      detached: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    return new Promise((resolve) =>
      mcp.once('message', (pids) => {
        writeFileSync(process.env.FIXTURE_PIDS, JSON.stringify(pids));
        resolve(pids);
      }),
    );
  }
  const late = process.argv[2] === 'late';
  const ready = late ? Promise.resolve([]) : startMcp();
  const input = createInterface({ input: process.stdin });
  if (late)
    input.on('close', () => {
      void startMcp();
    });
  input.on('line', async (line) => {
    const command = JSON.parse(line);
    console.log(
      JSON.stringify({
        id: command.id,
        type: 'response',
        command: command.type,
        success: true,
        data: { sessionId: JSON.stringify(await ready) },
      }),
    );
  });
  setInterval(() => {}, 1000);
}
