import { afterEach, expect, test } from 'vitest';

import { existsSync } from 'node:fs';

import type { PiPort } from '../src/domain/sessions/index.js';
import { sessionFixture } from './sessionsFixture.js';

const fixtures: Array<ReturnType<typeof sessionFixture>> = [];

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((value) => value.close()));
});

function controlledPi() {
  const control = {
    starts: 0,
    stops: 0,
    stopError: false,
    discoveryError: false,
  };
  const pi: PiPort = {
    close: async () => {},
    discoverModels: async () => [],
    start: (options) => {
      control.starts++;

      return {
        request: async (command) => {
          if (command.type === 'get_state' && control.discoveryError)
            throw new Error('Discovery failed');
          if (command.type === 'prompt') options.onEvent({ type: 'agent_start' });

          return { type: 'response', success: true, data: {} };
        },
        respond: async () => {},
        setGeneration: () => {},
        stop: async () => {
          control.stops++;

          if (control.stopError) throw new Error('Termination unconfirmed');

          options.onExit('Stopped');
        },
      };
    },
  };
  const value = sessionFixture({ pi, autoStart: false });

  fixtures.push(value);

  return { ...value, control };
}

test('bot session deletion rejects before stopping active work or releasing transcript ownership', async () => {
  const { sessions, repository, control } = controlledPi();
  const session = await sessions.create();

  sessions.start();

  const turn = sessions.submitTurn(session.id, 'retained', 'web', {
    message: 'active',
  });

  await expect.poll(() => sessions.getTurn(turn.id)?.status).toBe('running');
  await expect(sessions.delete(session.id)).rejects.toThrow('Bot sessions cannot be deleted');
  expect(() => repository.delete(session.id)).toThrow('Bot sessions cannot be deleted');
  expect(control.stops).toBe(0);
  expect(sessions.getTurn(turn.id)?.status).toBe('running');
  expect(sessions.register({ session_file: session.session_file! }).id).toBe(session.id);
  expect(existsSync(session.session_file!)).toBe(true);
  expect((await sessions.createForAgent(session.agent_id)).id).toBe(session.id);
  expect(control.starts).toBe(1);
});

test('archived session still reserves its bot identity and history', async () => {
  const { sessions, agents, repository } = controlledPi();
  const session = await sessions.create({ start: false });

  sessions.archive(session.id);
  agents.archive(session.agent_id);

  await expect(sessions.delete(session.id)).rejects.toThrow('Bot sessions cannot be deleted');
  expect(repository.forAgent(session.agent_id)?.id).toBe(session.id);
  expect(sessions.list({ archived: true }).map((row) => row.id)).toEqual([session.id]);
  expect(() => repository.insert({ ...session, id: 'otherSession' })).toThrow(/UNIQUE/);
});

test('failed startup retains the original session after confirmed cleanup', async () => {
  const { sessions, agents, control } = controlledPi();
  const agent = agents.create({ name: 'Failing' });
  const session = sessions.list()[0]!;

  control.discoveryError = true;

  await expect(sessions.createForAgent(agent.id)).rejects.toThrow('Discovery failed');
  expect(sessions.get(session.id)).not.toBeNull();

  control.discoveryError = false;

  expect((await sessions.createForAgent(agent.id)).id).toBe(session.id);
  expect(sessions.list()).toHaveLength(1);
});

test('failed startup cleanup retains transcript ownership when child termination is unconfirmed', async () => {
  const { sessions, control } = controlledPi();

  control.discoveryError = true;
  control.stopError = true;

  try {
    await expect(sessions.create()).rejects.toThrow('Termination unconfirmed');

    const [session] = sessions.list();

    expect(existsSync(session!.session_file!)).toBe(true);

    const registered = sessions.register({
      session_file: session!.session_file!,
    });

    expect(registered.id).toBe(session!.id);

    await sessions.open(registered.id);

    expect(control.starts).toBe(1);
  } finally {
    control.stopError = false;
  }
});
