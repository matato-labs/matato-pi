import { expect } from 'vitest';

import type { MemoryRecord, MemorySearchResult } from '../src/domain/memory/index.js';
import type { PiPort, RpcCommand, RuntimeStart } from '../src/domain/sessions/index.js';

import { apiFixture } from './apiFixture.js';

export function controlledMemoryPi() {
  const starts: Array<RuntimeStart> = [];
  const commands: Array<{ sessionId: string; command: RpcCommand }> = [];
  const workers = new Map<string, RuntimeStart>();
  const pi: PiPort = {
    start(options) {
      starts.push(options);
      workers.set(options.session.id, options);

      return {
        async request(command) {
          commands.push({ sessionId: options.session.id, command });

          return {
            type: 'response',
            success: true,
            data: { models: [{ provider: 'fixture', id: 'test' }] },
          };
        },
        async respond() {},
        async stop() {},
        setGeneration(generation) {
          options.generation = generation;
        },
      };
    },
    async discoverModels() {
      return [{ provider: 'fixture', id: 'test' }];
    },
    async close() {},
  };
  const worker = (id: string) => {
    const value = workers.get(id);

    if (!value) throw new Error(`No controlled worker for ${id}`);

    return value;
  };

  return {
    pi,
    starts,
    commands,
    begin: (id: string) => worker(id).onEvent({ type: 'agent_start' }),
    finish(id: string) {
      const { onEvent } = worker(id);

      onEvent({ type: 'message_end', message: { role: 'assistant', content: 'Done' } });
      onEvent({ type: 'agent_end' });
      onEvent({ type: 'agent_settled' });
    },
  };
}

export async function memoryApiFixture() {
  const transport = controlledMemoryPi();
  const fixture = await apiFixture({ pi: transport.pi });
  const { app, services } = fixture;
  const caller = async (name = 'Memory caller') => {
    const agent = services.agents.create({ name });
    const session = await services.sessions.createForAgent(agent.id);
    const headers = () => ({
      authorization: `Bearer ${services.bridge.issue(
        session.id,
        agent.id,
        services.sessions.peerContext(session.id).generation,
      )}`,
      'x-matato-pi-session': session.id,
    });

    return { agent, session, headers };
  };
  const queue = async (sessionId: string, grant = false) => {
    const before = new Set(services.sessions.turns(sessionId).map((turn) => turn.id));
    const response = await app.inject({
      method: 'POST',
      url: `/api/ui/sessions/${sessionId}/command`,
      payload: { type: 'prompt', message: 'Controlled web turn', allow_global_memory_write: grant },
    });

    expect(response.statusCode).toBe(204);
    const turn = services.sessions.turns(sessionId).find((value) => !before.has(value.id));

    if (!turn) throw new Error('Web command did not create a turn');

    return turn;
  };
  const begin = async (turn: { id: string; session_id: string }) => {
    await expect.poll(() => services.sessions.getTurn(turn.id)?.status).toBe('waiting');
    transport.begin(turn.session_id);
    await expect.poll(() => services.sessions.getTurn(turn.id)?.status).toBe('running');
  };

  return { ...fixture, transport, caller, queue, begin };
}

export type MemoryApiFixture = Awaited<ReturnType<typeof memoryApiFixture>>;
export type MemoryCallerFixture = Awaited<ReturnType<MemoryApiFixture['caller']>>;

export async function createMemory(
  fixture: MemoryApiFixture,
  caller: MemoryCallerFixture,
  text: string,
  scope: 'private' | 'global' = 'private',
): Promise<MemoryRecord> {
  const response = await fixture.app.inject({
    method: 'POST',
    url: '/api/internal/memories',
    headers: caller.headers(),
    payload: { text, scope },
  });

  expect(response.statusCode, response.body).toBe(201);

  return response.json<{ memory: MemoryRecord }>().memory;
}

export async function searchMemory(
  fixture: MemoryApiFixture,
  caller: MemoryCallerFixture,
  params: Record<string, string> = {},
): Promise<MemorySearchResult> {
  const response = await fixture.app.inject({
    url: `/api/internal/memories?${new URLSearchParams(params)}`,
    headers: caller.headers(),
  });

  expect(response.statusCode, response.body).toBe(200);

  return response.json<MemorySearchResult>();
}
