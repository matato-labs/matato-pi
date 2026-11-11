import { afterEach, expect, test } from 'vitest';

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { sessionFixture } from './sessionsFixture.ts';
import type { AgentProfile, JsonValue, PiPort } from '../src/domain/sessions/index.ts';

const fixtures: Array<ReturnType<typeof sessionFixture>> = [];

function fixture(overrides: Parameters<typeof sessionFixture>[0] = {}) {
  const value = sessionFixture(overrides);

  fixtures.push(value);

  return value;
}

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((value) => value.close()));
});

test('offline snapshots read only saved leaf, restore model/thinking and reject damaged trees or mismatched identities', async () => {
  const { sessions } = fixture();
  const session = await sessions.create();

  await sessions.stop(session.id);

  const header = JSON.parse(readFileSync(session.session_file!, 'utf8')) as {
    id: string;
  };
  const entry = (id: string, parentId: string | null, content: string) => ({
    type: 'message',
    id,
    parentId,
    message: { role: 'assistant', content },
  });
  const entries: Array<JsonValue> = [
    header,
    entry('root', null, 'root'),
    entry('abandoned', 'root', 'abandoned'),
    entry('leaf', 'root', 'selected'),
    {
      type: 'model_change',
      id: 'model',
      parentId: 'leaf',
      provider: 'fixture',
      modelId: 'test',
    },
    {
      type: 'thinking_level_change',
      id: 'thinking',
      parentId: 'model',
      thinkingLevel: 'high',
    },
  ];
  const save = (values: Array<JsonValue>) =>
    writeFileSync(
      session.session_file!,
      values.map((value) => JSON.stringify(value)).join('\n') + '\n',
    );

  save(entries);

  expect(sessions.snapshot(session.id).view.messages.map((message) => message.content)).toEqual([
    'root',
    'selected',
  ]);
  expect(sessions.snapshot(session.id).view.thinking_level).toBe('high');

  for (const bad of [
    [{ ...header, id: 'wrong' }],
    [header, entry('cycle', 'cycle', 'bad')],
    [header, entry('missing', 'absent', 'bad')],
    [header, entry('duplicate', null, 'one'), entry('duplicate', null, 'two')],
  ]) {
    save(bad);

    expect(() => sessions.snapshot(session.id)).toThrow('invalid');
    await expect(sessions.open(session.id)).rejects.toThrow('invalid');
  }
});

test('archived agents retain history and running session but cannot restart; automation result deduplicates durable source', async () => {
  const profile: AgentProfile = {
    id: 1,
    name: 'Agent',
    instructions: '',
    model: null,
    thinking_level: 'off',
    archived_at: null,
  };
  const { sessions, agents, repository } = fixture({ getAgent: () => profile });

  agents.create({ name: 'Agent' });

  const session = await sessions.createForAgent(1, {
    source: 'automation',
    start: false,
  });

  expect(session.session_file).toBeNull();

  const first = await sessions.runAutomationResult(1, session.id, 'done', 'job:1');

  expect(await sessions.runAutomationResult(1, session.id, 'done', 'job:1')).toEqual(first);
  await expect(sessions.runAutomationResult(2, session.id, 'done', 'job:2')).rejects.toThrow(
    'different agent',
  );

  const delivery = repository.bySource(`automation-result:${first.turn_id}`)!;

  expect((await sessions.waitTurn(delivery.id)).status).toBe('completed');
  profile.archived_at = new Date().toISOString();
  await sessions.open(session.id);
  await sessions.stop(session.id);

  await expect(sessions.open(session.id)).rejects.toThrow('archived');
  expect(sessions.snapshot(session.id).view.messages).toHaveLength(2);
});

test('deferred scanner preserves queued turns until bootstrap starts it', async () => {
  const { sessions } = fixture({ autoStart: false });
  const session = await sessions.create({ start: false });
  const turn = sessions.submitTurn(session.id, 'deferredStart', 'test', {
    message: 'done',
  });

  await Promise.resolve();
  sessions.scan();

  expect(sessions.getTurn(turn.id)?.status).toBe('queued');
  expect(sessions.get(session.id)?.session_file).toBeNull();

  sessions.start();

  expect((await sessions.waitTurn(turn.id)).status).toBe('completed');
});

test('unconfirmed tree termination keeps runtime ownership and durable admission reserved', async () => {
  let failStop = true;
  const pi: PiPort = {
    close: async () => {},
    discoverModels: async () => [],
    start: (options) => ({
      request: async (command) => {
        if (command.type === 'get_state')
          return {
            type: 'response',
            success: true,
            data: {
              sessionFile: options.session.session_file,
              sessionId: options.session.pi_session_id!,
            },
          };
        if (command.type === 'get_messages')
          return { type: 'response', success: true, data: { messages: [] } };
        if (command.type === 'prompt')
          queueMicrotask(() => options.onEvent({ type: 'agent_start' }));

        return { type: 'response', success: true };
      },
      respond: async () => {},
      setGeneration: () => {},
      stop: async () => {
        if (failStop) throw new Error('taskkill denied');

        options.onExit('Stopped');
      },
    }),
  };
  const value = fixture({ pi });

  try {
    const session = await value.sessions.create();
    const first = value.sessions.submitTurn(session.id, 'failedStop', 'test', {
      message: 'wait',
    });

    await expect.poll(() => value.sessions.getTurn(first.id)?.status).toBe('running');

    const next = value.sessions.submitTurn(session.id, 'reserved', 'test', {
      message: 'later',
    });

    await expect(value.sessions.cancelTurn(first.id)).rejects.toThrow('taskkill denied');
    expect(value.sessions.getTurn(first.id)?.status).toBe('uncertain');
    expect(value.sessions.getTurn(next.id)?.status).toBe('queued');
    expect(value.sessions.peerContext(session.id).status).toBe('interrupted');
  } finally {
    failStop = false;
  }
});

test('successive durable runs dispatch without depending on the periodic scanner', async () => {
  const { sessions } = fixture({ scanIntervalMs: 3_600_000 });
  const session = await sessions.create();

  for (const key of ['first', 'second', 'third']) {
    const turn = sessions.submitTurn(session.id, key, 'test', {
      message: 'done',
    });

    expect((await sessions.waitTurn(turn.id)).status).toBe('completed');
  }
});

test('deletion rejection preserves queued turns and their durable waiters', async () => {
  const { sessions } = fixture({ autoStart: false });
  const session = await sessions.create({ start: false });
  const turn = sessions.submitTurn(session.id, 'retained', 'test', {
    message: 'done',
  });
  const waiter = sessions.waitTurn(turn.id);

  await expect(sessions.delete(session.id)).rejects.toThrow('Bot sessions cannot be deleted');
  expect(sessions.getTurn(turn.id)?.status).toBe('queued');

  sessions.start();

  expect((await waiter).status).toBe('completed');
});

test.skipIf(process.platform !== 'linux')(
  'cancellation kills descendant tools even after Pi exits, then resolves waiting turn as cancelled',
  async () => {
    const { sessions, root } = fixture();
    const session = await sessions.create();
    const turn = sessions.submitTurn(session.id, 'tree', 'test', {
      message: 'child',
    });
    const waiting = sessions.waitTurn(turn.id);

    await expect.poll(() => existsSync(join(root, 'childPid'))).toBe(true);

    const pid = Number(readFileSync(join(root, 'childPid'), 'utf8'));

    await sessions.cancelTurn(turn.id);

    expect((await waiting).status).toBe('cancelled');
    await expect
      .poll(() => {
        try {
          return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.startsWith('Z') ?? false;
        } catch {
          return true;
        }
      })
      .toBe(true);
  },
);

test('events observe durable completion before uncapped hook; snapshots and notifications stay independently immutable', async () => {
  let observed = false;
  const value = fixture({
    onEvent: (id, generation, event) => {
      if (event.type !== 'agent_settled') return;

      expect(value.sessions.bySource('hook')?.status).toBe('completed');
      expect(value.sessions.peerContext(id).generation).toBe(generation);
      expect(value.sessions.peerContext(id).status).toBe('settled');

      observed = true;
    },
  });
  const session = await value.sessions.create();
  const before = value.sessions.peerContext(session.id).generation;
  const turn = value.sessions.submitTurn(session.id, 'hook', 'test', {
    message: 'done',
  });

  await value.sessions.waitTurn(turn.id);

  expect(observed).toBe(true);
  expect(value.sessions.peerContext(session.id).generation).not.toBe(before);

  const snapshot = value.sessions.snapshot(session.id);

  snapshot.view.messages.length = 0;

  expect(value.sessions.snapshot(session.id).view.messages).toHaveLength(2);
});
