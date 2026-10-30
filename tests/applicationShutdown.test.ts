import { fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { startApplication, type ApplicationOptions } from '../src/server/bootstrap.js';
import { controlledShutdownPi } from './applicationShutdownFixture.js';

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
  };
  return { options, directory, marker: join(directory, 'shutdownQuarantine.json') };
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

it('failed application cleanup retains the lease, private quarantine, usable SQLite and transcript ownership', async () => {
  const { backend, options, marker, control } = await application();
  const session = await backend.services.sessions.createGeneral();
  control.failStop = true;
  await expect(backend.close()).rejects.toThrow('shutdown was not confirmed');
  expect(control.live.has(session.id)).toBe(true);
  expect(backend.services.database.sqlite.open).toBe(true);
  expect(backend.services.sessions.get(session.id)?.session_file).toBe(session.session_file);
  expect(backend.services.agents.create({ name: 'SQLite still writable' }).name).toBe('SQLite still writable');
  expect(readFileSync(marker, 'utf8')).not.toContain(session.session_file);
  expect(JSON.parse(readFileSync(marker, 'utf8'))).toEqual({
    version: 1,
    owner: expect.any(String),
    pid: process.pid,
    shutdownStartedAt: expect.any(String),
  });
  if (process.platform !== 'win32') expect(statSync(marker).mode & 0o777).toBe(0o600);
  await expect(startApplication(options)).rejects.toThrow('Lock file is already being held');
  await expect(fetch(`${backend.url}/api/ui/agents`)).rejects.toThrow();
  await expect(backend.services.sessions.createGeneral()).rejects.toThrow('closed');
  expect(control.starts).toBe(1);
});

it('explicit retry confirms termination, removes its quarantine and allows the same transcript to reopen', async () => {
  const { backend, options, marker, control } = await application();
  const session = await backend.services.sessions.createGeneral();
  control.failStop = true;
  await expect(backend.close()).rejects.toThrow('shutdown was not confirmed');
  control.failStop = false;
  await backend.close();
  expect(control.stops).toBe(2);
  expect(control.live.size).toBe(0);
  expect(backend.services.database.sqlite.open).toBe(false);
  expect(existsSync(marker)).toBe(false);
  const next = await startApplication(options);
  cleanup.push(next.close);
  await next.services.sessions.open(session.id);
  expect(next.services.sessions.get(session.id)?.session_file).toBe(session.session_file);
  expect(control.starts).toBe(2);
  expect(control.live.size).toBe(1);
});

it('concurrent closes share cleanup and keep ingress closed and ownership held until confirmation', async () => {
  const { backend, options, marker, control } = await application();
  await backend.services.sessions.createGeneral();
  let release = () => {};
  control.stopGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = backend.close();
  try {
    expect(backend.close()).toBe(first);
    await expect.poll(() => control.stops).toBe(1);
    expect(backend.services.database.sqlite.open).toBe(true);
    expect(existsSync(marker)).toBe(true);
    await expect(fetch(`${backend.url}/api/ui/agents`)).rejects.toThrow();
    await expect(startApplication(options)).rejects.toThrow('Lock file is already being held');
  } finally {
    release();
    await first;
  }
  expect(backend.close()).toBe(first);
  expect(existsSync(marker)).toBe(false);
  expect(control.stops).toBe(1);
});

it('cleanup never removes a replaced quarantine and can finish after the original marker is restored', async () => {
  const { backend, options, marker, control } = await application();
  await backend.services.sessions.createGeneral();
  control.failStop = true;
  await expect(backend.close()).rejects.toThrow('shutdown was not confirmed');
  const original = readFileSync(marker, 'utf8');
  writeFileSync(marker, 'Another owner');
  control.failStop = false;
  try {
    await expect(backend.close()).rejects.toThrow('quarantine ownership changed');
    expect(control.live.size).toBe(0);
    expect(readFileSync(marker, 'utf8')).toBe('Another owner');
    await expect(startApplication(options)).rejects.toThrow('Lock file is already being held');
  } finally {
    writeFileSync(marker, original);
    await backend.close();
  }
  expect(existsSync(marker)).toBe(false);
});

it('logging initialization failure releases the lease and permits a repaired startup', async () => {
  const { options, directory, marker } = fixtureOptions();
  const logs = join(directory, 'logs');
  writeFileSync(logs, 'Not a directory');
  await expect(startApplication(options)).rejects.toThrow('EEXIST');
  expect(existsSync(`${directory}.lock`)).toBe(false);
  expect(existsSync(marker)).toBe(false);
  rmSync(logs);
  const backend = await startApplication(options);
  cleanup.push(backend.close);
  expect((await fetch(backend.url)).status).toBe(200);
});

it('parent death and a stale lease cannot bypass quarantine or start database recovery/workers', async () => {
  const { options, directory, marker } = fixtureOptions();
  const child = fork(resolve('tests/fixtures/applicationShutdown.ts'), [directory], {
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const exited = once(child, 'exit');
  try {
    expect((await once(child, 'message'))[0]).toBe('cleanupFailed');
    const alive = once(child, 'message');
    child.send('ping');
    expect((await alive)[0]).toBe('alive');
  } finally {
    expect(child.kill('SIGKILL')).toBe(true);
    expect((await exited)[1]).toBe('SIGKILL');
  }
  const stale = new Date(Date.now() - 180_000);
  utimesSync(`${directory}.lock`, stale, stale);
  const before = readFileSync(marker, 'utf8');
  // A corrupt database would throw a different error if startup touched storage before the quarantine check.
  writeFileSync(join(directory, 'pi-bot.sqlite3'), 'Do not open quarantined data');
  await expect(startApplication(options)).rejects.toThrow('Data directory quarantined');
  expect(readFileSync(marker, 'utf8')).toBe(before);
  expect(readFileSync(join(directory, 'pi-bot.sqlite3'), 'utf8')).toBe('Do not open quarantined data');
  expect(existsSync(`${directory}.lock`)).toBe(false);
});
