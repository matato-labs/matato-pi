import { afterEach, expect, test } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { PiPort } from '../src/domain/sessions/index.js';
import { openDatabase } from '../src/storage/database.js';
import { sessionFixture } from './sessionsFixture.js';

const fixtures: Array<ReturnType<typeof sessionFixture>> = [];
afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((value) => value.close()));
});
function gate() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
function controlledPi() {
  const control = {
    starts: 0,
    stops: 0,
    live: new Set<string>(),
    stopError: false,
    discoveryError: false,
    stopGate: Promise.resolve(),
    discoveryGate: Promise.resolve(),
  };
  const pi: PiPort = {
    close: async () => {},
    discoverModels: async () => [],
    start: (options) => {
      control.starts++;
      control.live.add(options.session.id);
      return {
        request: async (command) => {
          if (command.type === 'get_state') {
            await control.discoveryGate;
            if (control.discoveryError) throw new Error('Discovery failed');
          }
          if (command.type === 'prompt') options.onEvent({ type: 'agent_start' });
          return { type: 'response', success: true, data: {} };
        },
        respond: async () => {},
        setGeneration: () => {},
        stop: async () => {
          control.stops++;
          await control.stopGate;
          if (control.stopError) throw new Error('Termination unconfirmed');
          control.live.delete(options.session.id);
          options.onExit('Stopped');
        },
      };
    },
  };
  const value = sessionFixture({ pi, autoStart: false });
  fixtures.push(value);
  return { ...value, control };
}
function referenceSession(database: ReturnType<typeof openDatabase>, id: string) {
  database.sqlite.exec(
    "INSERT INTO agents(id,name,inserted_at,updated_at) VALUES(1,'Fixture','2026-01-01','2026-01-01')",
  );
  database.sqlite
    .prepare(
      "INSERT INTO automations(agent_id,session_id,job_name,schedule,user_prompt,inserted_at,updated_at) VALUES(1,?,'fixture','* * * * *','x','2026-01-01','2026-01-01')",
    )
    .run(id);
}

test('delayed delete retains metadata, turns and transcript reservation until termination, fencing concurrent operations', async () => {
  const { sessions, repository, control } = controlledPi();
  const session = await sessions.createGeneral();
  const turn = sessions.submitTurn(session.id, 'deletion', 'test', { message: 'pending' });
  repository.claim(turn.id);
  const waiter = expect(sessions.waitTurn(turn.id)).rejects.toThrow('deleted');
  const shutdown = gate();
  control.stopGate = shutdown.promise;
  const deleting = sessions.delete(session.id);
  try {
    expect(sessions.get(session.id)?.session_file).toBe(session.session_file);
    expect(sessions.getTurn(turn.id)?.status).toBe('dispatching');
    const registered = sessions.register({ session_file: session.session_file! });
    expect(registered.id).toBe(session.id);
    await expect(sessions.open(registered.id)).rejects.toThrow('stopping');
    await expect(sessions.delete(session.id)).rejects.toThrow('stopping');
    await expect(sessions.stop(session.id)).rejects.toThrow('stopping');
    await expect(sessions.cancelTurn(turn.id)).rejects.toThrow('stopping');
    expect(control.starts).toBe(1);
    expect(control.stops).toBe(1);
    expect(control.live.size).toBe(1);
  } finally {
    shutdown.release();
    await deleting;
  }
  await waiter;
  expect(sessions.get(session.id)).toBeNull();
  expect(sessions.getTurn(turn.id)).toBeNull();
  expect(existsSync(session.session_file!)).toBe(true);
  const replacement = sessions.register({ session_file: session.session_file! });
  expect(replacement.id).not.toBe(session.id);
  await sessions.open(replacement.id);
  expect(control.starts).toBe(2);
  expect(control.live.size).toBe(1);
});

test('failed deletion keeps durable metadata and uncertain admission, and registration/open cannot create another owner', async () => {
  const { sessions, repository, control } = controlledPi();
  const session = await sessions.createGeneral();
  const turn = sessions.submitTurn(session.id, 'failedDeletion', 'test', { message: 'active' });
  repository.claim(turn.id);
  control.stopError = true;
  try {
    await expect(sessions.delete(session.id)).rejects.toThrow('Termination unconfirmed');
    expect(sessions.get(session.id)?.session_file).toBe(session.session_file);
    expect(sessions.getTurn(turn.id)?.status).toBe('uncertain');
    expect(sessions.snapshot(session.id).view.status).toBe('interrupted');
    const registered = sessions.register({ session_file: session.session_file! });
    expect(registered.id).toBe(session.id);
    await sessions.open(registered.id);
    expect(control.starts).toBe(1);
    expect(control.live.size).toBe(1);
  } finally {
    control.stopError = false;
  }
  await sessions.delete(session.id);
  expect(sessions.get(session.id)).toBeNull();
  expect(control.live.size).toBe(0);
});

test('preexisting automation reference rejects deletion without stopping or changing active work', async () => {
  const { sessions, database, control } = controlledPi();
  const session = await sessions.createGeneral();
  sessions.start();
  const turn = sessions.submitTurn(session.id, 'referenced', 'test', { message: 'active' });
  await expect.poll(() => sessions.getTurn(turn.id)?.status).toBe('running');
  referenceSession(database, session.id);
  await expect(sessions.delete(session.id)).rejects.toThrow('Delete the automation before deleting its session');
  expect(control.stops).toBe(0);
  expect(control.live.size).toBe(1);
  expect(sessions.getTurn(turn.id)?.status).toBe('running');
  expect(sessions.peerContext(session.id).status).toBe('working');
});

test('SQL foreign-key guard still rejects a reference inserted by another connection during shutdown', async () => {
  const { sessions, root, control } = controlledPi();
  const session = await sessions.createGeneral();
  const turn = sessions.submitTurn(session.id, 'racedReference', 'test', { message: 'queued' });
  const shutdown = gate();
  control.stopGate = shutdown.promise;
  const deleting = expect(sessions.delete(session.id)).rejects.toThrow(
    'Delete the automation before deleting its session',
  );
  const second = openDatabase(join(root, 'data.sqlite'));
  try {
    referenceSession(second, session.id);
  } finally {
    second.close();
    shutdown.release();
  }
  await deleting;
  expect(sessions.get(session.id)?.session_file).toBe(session.session_file);
  expect(sessions.getTurn(turn.id)).not.toBeNull();
  expect(control.live.size).toBe(0);
});

test('delete waits for an already opening runtime without releasing its transcript reservation', async () => {
  const { sessions, control } = controlledPi();
  const session = await sessions.createGeneral({ start: false });
  const discovery = gate();
  const shutdown = gate();
  control.discoveryGate = discovery.promise;
  control.stopGate = shutdown.promise;
  const opening = sessions.open(session.id);
  await Promise.resolve();
  const deleting = sessions.delete(session.id);
  try {
    const file = sessions.get(session.id)!.session_file!;
    expect(sessions.register({ session_file: file }).id).toBe(session.id);
    await expect(sessions.open(session.id)).rejects.toThrow('stopping');
    discovery.release();
    await opening;
    expect(sessions.get(session.id)?.session_file).toBe(file);
    expect(control.starts).toBe(1);
  } finally {
    discovery.release();
    shutdown.release();
    await deleting;
  }
  expect(control.live.size).toBe(0);
});

test('failed startup cleanup also retains metadata when child termination is unconfirmed', async () => {
  const { sessions, control } = controlledPi();
  control.discoveryError = true;
  control.stopError = true;
  try {
    await expect(sessions.createGeneral()).rejects.toThrow('Termination unconfirmed');
    const [session] = sessions.list();
    expect(session?.session_file).toBeTruthy();
    expect(existsSync(session!.session_file!)).toBe(true);
    const registered = sessions.register({ session_file: session!.session_file! });
    expect(registered.id).toBe(session!.id);
    await sessions.open(registered.id);
    expect(control.starts).toBe(1);
    expect(control.live.size).toBe(1);
  } finally {
    control.stopError = false;
  }
});
