import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createApplication, startApplication, type ApplicationOptions } from '../src/server/bootstrap.js';
import { controlledShutdownPi } from './applicationShutdownFixture.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
function optionsFixture() {
  const directory = mkdtempSync(join(tmpdir(), 'startupShutdown'));
  writeFileSync(join(directory, 'index.html'), '<html><body>Fixture UI</body></html>');
  cleanup.push(async () => rmSync(directory, { recursive: true, force: true }));
  const options: ApplicationOptions = {
    dataDirectory: directory,
    sessionDirectory: join(directory, 'sessions'),
    uiDirectory: directory,
    port: 0,
    telemetryEndpoint: '',
    encryptionKey: Buffer.alloc(32, 7).toString('base64'),
  };
  return { options, directory, marker: join(directory, 'shutdownQuarantine.json') };
}
async function heldStartup() {
  const fixture = optionsFixture();
  const { pi, control } = controlledShutdownPi();
  const providerControl = { hold: false, starts: 0, stops: 0 };
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const provider = {
    verify: async () => ({ id: '100' }),
    start: async () => {
      providerControl.starts++;
      if (providerControl.hold) await gate;
      return () => {
        providerControl.stops++;
      };
    },
  };
  const options = { ...fixture.options, pi, providers: { telegram: provider, discord: provider } };
  const seed = await startApplication({ ...options, startWorkers: false });
  const session = await seed.services.sessions.createGeneral({ start: false });
  seed.services.sessions.submitTurn(session.id, 'queuedAtStartup', 'test', { message: 'Fixture queued work' });
  await seed.services.channels.saveIntegration('telegram', 'fixtureTelegram', ['42']);
  await seed.services.channels.saveIntegration('discord', 'fixtureDiscord', ['42']);
  await seed.close();
  providerControl.hold = true;
  providerControl.starts = 0;
  providerControl.stops = 0;
  const owner = createApplication(options);
  cleanup.push(async () => {
    control.failStop = false;
    release();
    await owner.close();
  });
  const starting = owner.start();
  const failed = expect(starting).rejects.toThrow();
  await expect.poll(() => providerControl.starts).toBe(1);
  await expect.poll(() => control.live.size).toBe(1);
  return { ...fixture, options, owner, failed, release, providerControl, control, session };
}

it('cancellation during acquisition never initializes SQLite or workers and releases the acquired lease', async () => {
  const { options, directory, marker } = optionsFixture();
  const owner = createApplication(options);
  const starting = expect(owner.start()).rejects.toThrow('aborted');
  await owner.close();
  await starting;
  expect(existsSync(join(directory, 'pi-bot.sqlite3'))).toBe(false);
  expect(existsSync(`${directory}.lock`)).toBe(false);
  expect(existsSync(marker)).toBe(false);
});

it('quit during held provider startup stops Pi admission immediately and does not start subsequent providers', async () => {
  const { owner, failed, release, control, providerControl, options, marker } = await heldStartup();
  let completed = false;
  const closing = owner.close().then(() => {
    completed = true;
  });
  try {
    await expect.poll(() => control.stops).toBe(1);
    expect(control.live.size).toBe(0);
    expect(completed).toBe(false);
    expect(existsSync(marker)).toBe(true);
    await expect(startApplication(options)).rejects.toThrow('Lock file is already being held');
  } finally {
    release();
    await closing;
    await failed;
  }
  expect(providerControl.starts).toBe(1);
  expect(providerControl.stops).toBe(1);
  expect(existsSync(marker)).toBe(false);
  const next = await startApplication({ ...options, startWorkers: false });
  cleanup.push(next.close);
  expect(next.services.database.sqlite.open).toBe(true);
});

it('failed pending-startup cleanup preserves quarantine and ownership, and its early owner can explicitly retry', async () => {
  const { owner, failed, release, control, providerControl, options, marker, session } = await heldStartup();
  control.failStop = true;
  const rejected = expect(owner.close()).rejects.toThrow('shutdown was not confirmed');
  await expect.poll(() => control.stops).toBe(1);
  release();
  await rejected;
  await failed;
  expect(control.live.has(session.id)).toBe(true);
  expect(existsSync(marker)).toBe(true);
  expect(providerControl.starts).toBe(1);
  await expect(startApplication(options)).rejects.toThrow('Lock file is already being held');
  control.failStop = false;
  await owner.close();
  expect(control.stops).toBe(2);
  expect(control.live.size).toBe(0);
  expect(existsSync(marker)).toBe(false);
  const next = await startApplication({ ...options, startWorkers: false });
  cleanup.push(next.close);
  expect(next.services.sessions.get(session.id)).not.toBeNull();
});
