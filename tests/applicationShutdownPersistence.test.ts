import { fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { expect, it } from 'vitest';

it('failed cleanup with no active Pi handles retains the parent until explicit successful retry', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'shutdownKeepalive'));

  writeFileSync(join(directory, 'index.html'), '<html><body>Fixture UI</body></html>');

  const child = fork(resolve('tests/fixtures/applicationShutdownKeepalive.ts'), [directory], {
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const exited = once(child, 'exit');
  const prematureExit = exited.then(() => {
    throw new Error('Parent exited before confirmed cleanup');
  });

  try {
    const [message] = await Promise.race([once(child, 'message'), prematureExit]);

    expect(message).toBe('retained');
    expect(existsSync(`${directory}.lock`)).toBe(true);

    const recovered = once(child, 'message');

    child.send('retry');

    expect((await recovered)[0]).toBe('recovered');
    expect((await exited)[0]).toBe(0);
    expect(existsSync(`${directory}.lock`)).toBe(false);
  } finally {
    child.kill('SIGKILL');
    await exited;
    rmSync(directory, { recursive: true, force: true });
    rmSync(`${directory}.lock`, { recursive: true, force: true });
  }
});
