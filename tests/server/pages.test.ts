import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { test } from 'vitest';

import { createHttpServer } from '../../src/server/httpLifecycle.ts';
import { registerPages } from '../../src/server/pages.ts';

test('serves static files with spaces and Unicode in their URL', async ({
  expect,
  onTestFinished,
}) => {
  const directory = await mkdtemp(join(tmpdir(), 'matato-pi-pages-'));
  const server = createHttpServer();
  onTestFinished(async () => {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  });
  const name = 'Résumé 2026.txt';
  const contents = 'Static file contents';
  await writeFile(join(directory, 'index.html'), '<!doctype html>');
  await writeFile(join(directory, name), contents);
  registerPages(server.app, directory);
  const url = await server.listen(0);

  const response = await fetch(`${url}/${encodeURIComponent(name)}`);

  expect(response.status).toBe(200);
  expect(await response.text()).toBe(contents);
});
