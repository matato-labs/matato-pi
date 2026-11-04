import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, expect, test, vi } from 'vitest';

import { apiFixture } from './apiFixture.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

test('disabled Fastify logging still reports startup and unexpected repository failures through redacted operations', async () => {
  vi.stubEnv('MATATO_PI_TEST_TOKEN', 'privateApiToken');

  const { app, sessions, repository, operations, root, services } = await apiFixture();
  const session = await sessions.createForAgent(
    services.agents.create({ name: 'Diagnostics fixture' }).id,
    {
      start: false,
    },
  );
  const startup = new Error(
    'Could not start Pi: spawn /private/missingPi ENOENT Bearer privateApiToken',
  );
  const open = vi.spyOn(sessions, 'open').mockRejectedValue(startup);
  const report = vi.spyOn(services.diagnostics, 'reportError');
  const failed = await app.inject({ method: 'POST', url: `/api/ui/sessions/${session.id}/open` });

  expect(failed.statusCode).toBe(422);
  expect(failed.json()).toEqual({ error: 'Operation failed' });

  open.mockRestore();

  const failure = new Error(
    'SQLITE_ERROR /private/data.sqlite requestBody=privatePrompt https://api.telegram.org/botprivateApiToken/sendMessage',
  );
  const storage = vi.spyOn(repository, 'update').mockImplementation(() => {
    throw failure;
  });
  const unexpected = await app.inject({
    method: 'PATCH',
    url: `/api/ui/sessions/${session.id}`,
    payload: { name: 'privatePrompt' },
  });

  expect(unexpected.statusCode).toBe(500);
  expect(unexpected.json()).toEqual({ error: 'Operation failed' });

  storage.mockRestore();

  expect(report).toHaveBeenNthCalledWith(1, startup);
  expect(report).toHaveBeenNthCalledWith(2, failure);

  const diagnostics = operations.snapshot();

  expect(diagnostics.logs.map((log) => log.level)).toEqual(['error', 'error']);
  expect(diagnostics.logs[0]?.message).toContain('Could not start Pi:');
  expect(diagnostics.logs[1]?.message).toContain('SQLITE_ERROR');
  expect(diagnostics.metrics).toContainEqual({ name: 'Operational failures', value: 2 });

  const persisted = readFileSync(join(root, 'logs', 'web-app.log'), 'utf8');

  expect(persisted).toContain('[redacted]');
  expect(persisted).not.toContain('privateApiToken');
  expect(JSON.stringify(diagnostics)).not.toContain('privateApiToken');
});

test('a broken diagnostic sink and inherited object-key error cannot leak internal details in the response', async () => {
  const { app, services } = await apiFixture();

  vi.spyOn(services.agents, 'list').mockImplementation(() => {
    throw new Error('constructor');
  });
  vi.spyOn(services.diagnostics, 'reportError').mockImplementation(() => {
    throw new Error('EACCES /private/log/path');
  });

  const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
  const response = await app.inject('/api/ui/agents');

  expect(response.statusCode).toBe(500);
  expect(response.json()).toEqual({ error: 'Operation failed' });
  expect(stderr).toHaveBeenCalledWith('API error reporting failed');
});

test('known session validation and not-found errors keep their status and safe payload without operational failures', async () => {
  const { app, sessions, operations, services } = await apiFixture();
  const session = await sessions.createForAgent(
    services.agents.create({ name: 'Diagnostics fixture' }).id,
    {
      start: false,
    },
  );
  const invalid = await app.inject({
    method: 'PATCH',
    url: `/api/ui/sessions/${session.id}`,
    payload: { pinned_at: 'not a timestamp' },
  });

  expect(invalid.statusCode).toBe(422);
  expect(invalid.json()).toEqual({ error: 'Operation failed' });

  const missing = await app.inject('/api/ui/sessions/missing/snapshot');

  expect(missing.statusCode).toBe(404);
  expect(missing.json()).toEqual({ error: 'Session not found' });

  const malformed = await app.inject({
    method: 'PATCH',
    url: `/api/ui/sessions/${session.id}`,
    headers: { 'content-type': 'application/json' },
    payload: '{',
  });

  expect(malformed.statusCode).toBe(400);
  expect(malformed.json()).toEqual({ error: 'Invalid JSON' });
  expect(operations.snapshot().logs).toEqual([]);
  expect(operations.snapshot().metrics).toContainEqual({ name: 'Operational failures', value: 0 });
});
