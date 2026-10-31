import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { createOperations } from '../src/server/operations.js';

it('bounds diagnostic logs, redacts credentials, and records request outcomes', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'piOperations'));
  const operations = createOperations(directory, '');

  try {
    operations.log(
      'error',
      'Bearer privateToken https://api.telegram.org/botprivateToken/sendMessage',
    );

    const file = join(directory, 'logs', 'web-app.log');

    expect(readFileSync(file, 'utf8')).not.toContain('privateToken');
    expect(statSync(file).mode & 0o777).toBe(0o600);

    for (let index = 0; index < 310; index++) operations.log('info', `event ${index}`);

    operations.request('GET /api/ui/diagnostics', 200, 1);
    operations.request('POST /api/ui/sessions', 500, 1);
    operations.reportError(new Error('Pi unavailable: Bearer privateToken'));
    operations.recordQuery({ operation: 'prepare', elapsedMs: 2, failed: false });
    operations.recordQuery({ operation: 'get', elapsedMs: 7, failed: false });
    operations.recordQuery({ operation: 'run', elapsedMs: 3, failed: true });

    const snapshot = operations.snapshot();

    expect(snapshot.logs).toHaveLength(300);
    expect(snapshot.logs.at(-1)?.message).toBe('Pi unavailable: Bearer [redacted]');
    expect(snapshot.metrics).toEqual([
      { name: 'HTTP requests', value: 2 },
      { name: 'HTTP failures', value: 1 },
      { name: 'Operational failures', value: 1 },
      { name: 'DB executions', value: 2 },
      { name: 'DB failures', value: 1 },
      { name: 'DB execution time', value: 10, unit: 'ms' },
      { name: 'DB preparation time', value: 2, unit: 'ms' },
      { name: 'DB slowest execution', value: 7, unit: 'ms' },
    ]);
    expect(snapshot.telemetry).toEqual({ enabled: false, status: 'disabled' });
  } finally {
    await operations.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
