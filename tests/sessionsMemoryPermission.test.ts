import { afterEach, expect, test, vi } from 'vitest';

import {
  validateTurn,
  type PiEvent,
  type PiPort,
  type RpcCommand,
  type TurnInput,
  type TurnStatus,
} from '../src/domain/sessions/index.js';
import { sessionFixture } from './sessionsFixture.js';

const fixtures: Array<ReturnType<typeof sessionFixture>> = [];

function fixture(pi?: PiPort) {
  const value = sessionFixture(pi ? { pi } : {});
  fixtures.push(value);

  return value;
}

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((value) => value.close()));
});

test('only the actual running web turn grants permission; queued grants never override it', async () => {
  const sent: Array<RpcCommand> = [];
  let emit: (event: PiEvent) => void = () => {};
  let starts = 0;
  const pi: PiPort = {
    start(options) {
      starts += 1;
      emit = options.onEvent;

      return {
        async request(command) {
          if (command.type === 'prompt') {
            sent.push(command);
            emit({ type: 'agent_start' });
          }

          return { type: 'response', success: true, data: {} };
        },
        async respond() {},
        async stop() {},
        setGeneration() {},
      };
    },
    async discoverModels() {
      return [];
    },
    async close() {},
  };
  const { sessions } = fixture(pi);
  const finish = () => {
    emit({ type: 'message_end', message: { role: 'assistant', content: 'Done' } });
    emit({ type: 'agent_end' });
    emit({ type: 'agent_settled' });
  };
  const session = await sessions.create();
  const first = sessions.submitTurn(session.id, 'first', 'web', { message: 'wait' });

  await expect.poll(() => sessions.getTurn(first.id)?.status).toBe('running');
  const generation = sessions.peerContext(session.id).generation;
  const queued = sessions.submitTurn(session.id, 'grant', 'web', {
    message: 'wait',
    allow_global_memory_write: true,
  });

  expect(sessions.getTurn(queued.id)?.status).toBe('queued');
  expect(sessions.canWriteGlobalMemory(session.id, generation)).toBe(false);
  finish();
  await expect.poll(() => sessions.getTurn(queued.id)?.status).toBe('running');

  const current = sessions.peerContext(session.id).generation;
  expect(sessions.canWriteGlobalMemory(session.id, current)).toBe(true);
  expect(sessions.canWriteGlobalMemory(session.id, generation)).toBe(false);
  expect(sessions.canWriteGlobalMemory(session.id, 'stale')).toBe(false);
  expect(sessions.canWriteGlobalMemory('missing', current)).toBe(false);

  const next = sessions.submitTurn(session.id, 'next', 'web', { message: 'wait' });
  expect(sessions.canWriteGlobalMemory(session.id, current)).toBe(true);
  finish();
  await expect.poll(() => sessions.getTurn(next.id)?.status).toBe('running');
  expect(
    sessions.canWriteGlobalMemory(session.id, sessions.peerContext(session.id).generation),
  ).toBe(false);
  expect(sessions.canWriteGlobalMemory(session.id, current)).toBe(false);

  expect(starts).toBe(1);
  expect(sent).toHaveLength(3);
  for (const command of sent) expect(command).not.toHaveProperty('allow_global_memory_write');
});

test('durable JSON preserves explicit opt-in and old input remains denied', async () => {
  const { sessions, repository } = fixture();
  const session = await sessions.create();
  const turn = sessions.submitTurn(session.id, 'json', 'web', {
    message: 'wait',
    allow_global_memory_write: true,
  });

  expect(repository.getTurn(turn.id)?.input).toEqual({
    message: 'wait',
    allow_global_memory_write: true,
  });
  await expect.poll(() => sessions.getTurn(turn.id)?.status).toBe('running');
  const generation = sessions.peerContext(session.id).generation;
  expect(sessions.canWriteGlobalMemory(session.id, generation)).toBe(true);

  const stored = repository.getTurn(turn.id)!;
  const lookup = vi.spyOn(repository, 'getTurn');
  for (const source_kind of ['automation', 'bot_message']) {
    lookup.mockReturnValue({ ...stored, source_kind });
    expect(sessions.canWriteGlobalMemory(session.id, generation)).toBe(false);
  }
  lookup.mockReturnValue({ ...stored, input: { message: 'wait' } });
  expect(sessions.canWriteGlobalMemory(session.id, generation)).toBe(false);
  lookup.mockReturnValue({
    ...stored,
    input: { message: 'wait', allow_global_memory_write: false },
  });
  expect(sessions.canWriteGlobalMemory(session.id, generation)).toBe(false);
  lookup.mockReturnValue(null);
  expect(sessions.canWriteGlobalMemory(session.id, generation)).toBe(false);
  lookup.mockImplementation(() => {
    throw new Error('Storage unavailable');
  });
  expect(sessions.canWriteGlobalMemory(session.id, generation)).toBe(false);
  lookup.mockRestore();

  const statuses: Array<TurnStatus> = [
    'queued',
    'dispatching',
    'waiting',
    'uncertain',
    'failed',
    'completed',
    'cancelled',
  ];
  for (const status of statuses) {
    repository.changeTurn(turn.id, { status }, ['running', ...statuses]);
    expect(repository.getTurn(turn.id)?.status).toBe(status);
    expect(sessions.canWriteGlobalMemory(session.id, generation)).toBe(false);
  }
  repository.changeTurn(turn.id, { status: 'running' }, ['cancelled']);
  expect(sessions.canWriteGlobalMemory(session.id, generation)).toBe(true);

  await sessions.close();
  expect(sessions.canWriteGlobalMemory(session.id, generation)).toBe(false);
});

test.each(['cancel', 'stop', 'abort'] as const)(
  'permission ends immediately on %s',
  async (action) => {
    const { sessions } = fixture();
    const session = await sessions.create();
    const turn = sessions.submitTurn(session.id, action, 'web', {
      message: 'wait',
      allow_global_memory_write: true,
    });
    await expect.poll(() => sessions.getTurn(turn.id)?.status).toBe('running');
    const generation = sessions.peerContext(session.id).generation;
    expect(sessions.canWriteGlobalMemory(session.id, generation)).toBe(true);

    const pending =
      action === 'cancel'
        ? sessions.cancelTurn(turn.id)
        : action === 'stop'
          ? sessions.stop(session.id)
          : sessions.command(session.id, { type: 'abort' });
    // Abort first opens the runtime; its barrier is installed on the next microtask.
    await Promise.resolve();
    expect(sessions.canWriteGlobalMemory(session.id, generation)).toBe(false);
    await pending;
    expect(sessions.canWriteGlobalMemory(session.id, generation)).toBe(false);
  },
);

test.each(['reject', 'throw'] as const)(
  'failed abort (%s) never restores the running turn grant',
  async (failure) => {
    let emit: (event: PiEvent) => void = () => {};
    const pi: PiPort = {
      start(options) {
        emit = options.onEvent;
        return {
          async request(command) {
            if (command.type === 'prompt') emit({ type: 'agent_start' });
            if (command.type === 'abort') {
              if (failure === 'throw') throw new Error('Abort delivery uncertain');
              return { type: 'response', success: false, error: 'Abort rejected' };
            }
            return { type: 'response', success: true, data: {} };
          },
          async respond() {},
          async stop() {},
          setGeneration() {},
        };
      },
      async discoverModels() {
        return [];
      },
      async close() {},
    };
    const { sessions } = fixture(pi);
    const session = await sessions.create();
    const turn = sessions.submitTurn(session.id, 'grant-before-abort', 'web', {
      message: 'wait',
      allow_global_memory_write: true,
    });
    await expect.poll(() => sessions.getTurn(turn.id)?.status).toBe('running');
    const generation = sessions.peerContext(session.id).generation;
    expect(sessions.canWriteGlobalMemory(session.id, generation)).toBe(true);

    const abort = sessions.command(session.id, { type: 'abort' });
    if (failure === 'throw') await expect(abort).rejects.toThrow('Abort delivery uncertain');
    else expect((await abort).success).toBe(false);

    expect(sessions.getTurn(turn.id)?.status).toBe('running');
    expect(sessions.canWriteGlobalMemory(session.id, generation)).toBe(false);
  },
);

test.each(['cancel', 'stop'] as const)(
  'failed %s cannot restore consent through a retained dialog',
  async (action) => {
    let emit: (event: PiEvent) => void = () => {};
    let failStop = true;
    const pi: PiPort = {
      start(options) {
        emit = options.onEvent;
        return {
          async request(command) {
            if (command.type === 'prompt') emit({ type: 'agent_start' });
            return { type: 'response', success: true, data: {} };
          },
          async respond() {},
          async stop() {
            if (!failStop) return;
            failStop = false;
            throw new Error('Stop unconfirmed');
          },
          setGeneration() {},
        };
      },
      async discoverModels() {
        return [];
      },
      async close() {},
    };
    const { sessions } = fixture(pi);
    const session = await sessions.create();
    const turn = sessions.submitTurn(session.id, 'grant-before-stop', 'web', {
      message: 'wait',
      allow_global_memory_write: true,
    });
    await expect.poll(() => sessions.getTurn(turn.id)?.status).toBe('running');
    const generation = sessions.peerContext(session.id).generation;
    expect(sessions.canWriteGlobalMemory(session.id, generation)).toBe(true);
    emit({ type: 'extension_ui_request', id: 'retained', method: 'confirm', title: 'Confirm' });

    const stopped = action === 'cancel' ? sessions.cancelTurn(turn.id) : sessions.stop(session.id);
    await expect(stopped).rejects.toThrow('Stop unconfirmed');
    expect(sessions.getTurn(turn.id)?.status).toBe('uncertain');
    expect(sessions.canWriteGlobalMemory(session.id, generation)).toBe(false);
    await sessions.respond(session.id, {
      type: 'extension_ui_response',
      id: 'retained',
      confirmed: true,
    });
    expect(sessions.getTurn(turn.id)?.status).toBe('running');
    expect(sessions.canWriteGlobalMemory(session.id, generation)).toBe(false);
  },
);

test('validation rejects forged booleans and non-web grants without parsing message intent', async () => {
  const { sessions } = fixture();
  const session = await sessions.create();
  for (const source of ['bot_message', 'automation', 'test']) {
    expect(() =>
      sessions.submitTurn(session.id, source, source, {
        message: 'Remember this',
        allow_global_memory_write: true,
      }),
    ).toThrow('requires a web turn');
    expect(() =>
      validateTurn({ message: 'x', allow_global_memory_write: false }, source, source),
    ).not.toThrow();
  }
  for (const value of ['true', 1, null, {}]) {
    const input = JSON.parse(
      JSON.stringify({ message: 'x', allow_global_memory_write: value }),
    ) as TurnInput;
    expect(() => validateTurn(input, 'forged', 'web')).toThrow('Invalid global memory permission');
  }
  const turn = sessions.submitTurn(session.id, 'text', 'web', {
    message: 'Remember this globally',
  });
  expect(sessions.getTurn(turn.id)?.input).toEqual({ message: 'Remember this globally' });
  await sessions.waitTurn(turn.id);
  expect(
    sessions.canWriteGlobalMemory(session.id, sessions.peerContext(session.id).generation),
  ).toBe(false);
});

test('rejected opted-in messages require a new submission instead of inheriting a grant on retry', async () => {
  const { sessions } = fixture();
  const session = await sessions.create();
  const turn = sessions.submitTurn(session.id, 'reject', 'web', {
    message: 'reject',
    allow_global_memory_write: true,
  });
  await sessions.waitTurn(turn.id);
  expect(() => sessions.retryTurn(turn.id)).toThrow('Submit a new message');
});
