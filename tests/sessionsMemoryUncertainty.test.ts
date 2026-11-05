import { afterEach, expect, test } from 'vitest';

import { createMemoryService, MemoryError, type MemoryCaller } from '../src/domain/memory/index.js';
import type { PiEvent, PiPort, RpcResponse } from '../src/domain/sessions/index.js';
import { memorySessions } from '../src/server/adapters.js';
import { createMemoryRepository } from '../src/storage/memoryRepository.js';
import { sessionFixture } from './sessionsFixture.js';

const fixtures: Array<ReturnType<typeof sessionFixture>> = [];

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((fixture) => fixture.close()));
});

function uncertaintyFixture(cause: 'timeout' | 'runtime') {
  let emit: (event: PiEvent) => void = () => {};
  let failRuntime: (message: string) => void = () => {};
  let rejectPrompt: (error: Error) => void = () => {};
  const pi: PiPort = {
    start(options) {
      emit = options.onEvent;
      failRuntime = (message) => options.onFailure?.(message);
      return {
        async request(command) {
          if (command.type === 'prompt') {
            emit({ type: 'agent_start' });
            if (cause === 'timeout') {
              return new Promise<RpcResponse>((_resolve, reject) => {
                rejectPrompt = reject;
              });
            }
          }
          return { type: 'response', success: true, data: {} };
        },
        async respond() {},
        async stop() {
          rejectPrompt(new Error('Stopped'));
        },
        setGeneration() {},
      };
    },
    async discoverModels() {
      return [];
    },
    async close() {},
  };
  const fixture = sessionFixture({ pi });
  fixtures.push(fixture);
  return {
    ...fixture,
    emit: (event: PiEvent) => emit(event),
    fail() {
      if (cause === 'timeout') rejectPrompt(new Error('Prompt delivery timed out'));
      else failRuntime('Runtime delivery uncertain');
    },
  };
}

test.each([
  ['timeout', 'dialog'],
  ['timeout', 'late-start'],
  ['runtime', 'dialog'],
  ['runtime', 'late-start'],
] as const)('uncertain %s delivery cannot regain consent through %s', async (cause, resume) => {
  const fixture = uncertaintyFixture(cause);
  const { sessions } = fixture;
  const session = await sessions.create();
  const turn = sessions.submitTurn(session.id, 'granted-message', 'web', {
    message: 'Save the approved shared fact',
    allow_global_memory_write: true,
  });
  await expect.poll(() => sessions.getTurn(turn.id)?.status).toBe('running');
  const caller = (): MemoryCaller => ({
    agentId: session.agent_id,
    sessionId: session.id,
    generation: sessions.peerContext(session.id).generation,
  });
  const memory = createMemoryService({
    repository: createMemoryRepository(fixture.database),
    sessions: memorySessions(sessions),
  });
  const original = memory.create(caller(), { text: 'Approved shared fact', scope: 'global' });
  fixture.emit({
    type: 'extension_ui_request',
    id: 'retained',
    method: 'confirm',
    title: 'Confirm',
  });
  fixture.fail();
  await expect.poll(() => sessions.getTurn(turn.id)?.status).toBe('uncertain');
  expect(sessions.canWriteGlobalMemory(session.id, caller().generation)).toBe(false);

  if (resume === 'dialog') {
    await sessions.respond(session.id, {
      type: 'extension_ui_response',
      id: 'retained',
      confirmed: true,
    });
  } else fixture.emit({ type: 'agent_start' });

  expect(sessions.getTurn(turn.id)?.status).toBe('running');
  expect(sessions.canWriteGlobalMemory(session.id, caller().generation)).toBe(false);
  expect(() => memory.create(caller(), { text: 'Unauthorized', scope: 'global' })).toThrow(
    MemoryError,
  );
  expect(() =>
    memory.update(caller(), { id: original.id, revision: 1, text: 'Unauthorized' }),
  ).toThrow(expect.objectContaining({ code: 'global_permission', status: 403 }));
  expect(() => memory.delete(caller(), { id: original.id, revision: 1 })).toThrow(
    expect.objectContaining({ code: 'global_permission', status: 403 }),
  );
  expect(memory.search(caller()).memories).toEqual([original]);
});
