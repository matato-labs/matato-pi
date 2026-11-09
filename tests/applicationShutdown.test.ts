import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import { createSecretStoreFixture } from './secretStoreFixture.ts';
import { startApplication, type ApplicationOptions } from '../src/server/bootstrap.ts';
import { controlledShutdownPi } from './applicationShutdownFixture.ts';

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

function fixtureOptions() {
  const directory = mkdtempSync(join(tmpdir(), 'applicationShutdown'));

  writeFileSync(join(directory, 'index.html'), '<html><body>Fixture UI</body></html>');
  cleanup.push(async () => rmSync(directory, { force: true, recursive: true }));

  const options: ApplicationOptions = {
    dataDirectory: directory,
    sessionDirectory: join(directory, 'sessions'),
    uiDirectory: directory,
    port: 0,
    startWorkers: false,
    telemetryEndpoint: '',
    secretStore: createSecretStoreFixture(),
  };

  return { options, directory };
}

async function application() {
  const fixture = fixtureOptions();
  const { pi, control } = controlledShutdownPi();
  const options = { ...fixture.options, pi };
  const backend = await startApplication(options);

  cleanup.push(async () => {
    control.failStop = false;
    await backend.close();
  });

  return { ...fixture, options, backend, control };
}

it('failed application cleanup retains the lease, usable SQLite and transcript ownership', async () => {
  const { backend, options, control } = await application();
  const agent = backend.services.agents.create({ name: 'Shutdown fixture' });
  const session = await backend.services.sessions.createForAgent(agent.id);

  control.failStop = true;

  await expect(backend.close()).rejects.toThrow('shutdown was not confirmed');
  expect(control.live.has(session.id)).toBe(true);
  expect(backend.services.database.sqlite.open).toBe(true);
  expect(backend.services.sessions.get(session.id)?.session_file).toBe(session.session_file);
  expect(backend.services.agents.create({ name: 'SQLite still writable' }).name).toBe(
    'SQLite still writable',
  );
  await expect(startApplication(options)).rejects.toThrow('Lock file is already being held');
  await expect(fetch(`${backend.url}/api/ui/agents`)).rejects.toThrow();
  await expect(backend.services.sessions.createForAgent(agent.id)).rejects.toThrow('closed');
  expect(control.starts).toBe(1);
});

it('explicit retry confirms termination and allows the same transcript to reopen', async () => {
  const { backend, options, control } = await application();
  const session = await backend.services.sessions.createForAgent(
    backend.services.agents.create({ name: 'Shutdown fixture' }).id,
  );

  control.failStop = true;

  await expect(backend.close()).rejects.toThrow('shutdown was not confirmed');

  control.failStop = false;
  await backend.close();

  expect(control.stops).toBe(2);
  expect(control.live.size).toBe(0);
  expect(backend.services.database.sqlite.open).toBe(false);

  const next = await startApplication(options);

  cleanup.push(next.close);
  await next.services.sessions.open(session.id);

  expect(next.services.sessions.get(session.id)?.session_file).toBe(session.session_file);
  expect(control.starts).toBe(2);
  expect(control.live.size).toBe(1);
});

it('concurrent closes share cleanup and keep ingress closed and ownership held until confirmation', async () => {
  const { backend, options, control } = await application();

  await backend.services.sessions.createForAgent(
    backend.services.agents.create({ name: 'Shutdown fixture' }).id,
  );

  let release = () => {};

  control.stopGate = new Promise<void>((resolve) => {
    release = resolve;
  });

  const first = backend.close();

  try {
    expect(backend.close()).toBe(first);
    await expect.poll(() => control.stops).toBe(1);
    expect(backend.services.database.sqlite.open).toBe(true);
    await expect(fetch(`${backend.url}/api/ui/agents`)).rejects.toThrow();
    await expect(startApplication(options)).rejects.toThrow('Lock file is already being held');
  } finally {
    release();
    await first;
  }

  expect(backend.close()).toBe(first);
  expect(control.stops).toBe(1);
});

it('logging initialization failure releases the lease and permits a repaired startup', async () => {
  const { options, directory } = fixtureOptions();
  const logs = join(directory, 'logs');

  writeFileSync(logs, 'Not a directory');

  await expect(startApplication(options)).rejects.toThrow('EEXIST');
  expect(existsSync(`${directory}.lock`)).toBe(false);

  rmSync(logs);

  const backend = await startApplication(options);

  cleanup.push(backend.close);

  expect((await fetch(backend.url)).status).toBe(200);
});
