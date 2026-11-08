import { expect, it, vi } from 'vitest';

import { createAgentsService, type AgentsService } from '../src/domain/agents/index.ts';
import { createBotMessages, type BotMessage } from '../src/domain/botMessages/index.ts';
import { botAgents, botSessions, sessionAgent } from '../src/server/adapters.ts';
import { createAgentsRepository } from '../src/storage/agentsRepository.ts';
import { createBotMessagesRepository } from '../src/storage/botMessagesRepository.ts';
import { sessionFixture } from './sessionsFixture.ts';

const timestamp = '2026-01-01T00:00:00.000Z';
const answer = (content: string) => ({ role: 'assistant' as const, content, stopReason: 'stop' });

type TurnOrder = { id: string; insertedAt: string };

function completeInitialTurn(
  repository: ReturnType<typeof sessionFixture>['repository'],
  sessionId: string,
  parent: BotMessage,
) {
  const initial = repository.enqueue({
    id: 'initial',
    session_id: sessionId,
    source_key: `bot-message:${parent.id}`,
    source_kind: 'bot_message',
    input: { message: parent.message },
    status: 'queued',
    result: null,
    response: null,
    error: null,
    started_at: null,
    inserted_at: '2025-12-31T23:59:59.999Z',
    updated_at: timestamp,
  });

  repository.changeTurn(
    initial.id,
    { status: 'completed', result: answer('Waiting for children') },
    ['queued'],
  );
}

function messageRows(
  repository: ReturnType<typeof createBotMessagesRepository>,
  sourceId: string,
  sourceBotId: number,
) {
  return (changes: Partial<BotMessage>) =>
    repository.insert({
      id: 'root',
      parentId: null,
      sourceSessionId: sourceId,
      recipientId: sourceBotId,
      sessionId: sourceId,
      generation: 'generation',
      message: '',
      threadMode: 'new',
      status: 'running',
      result: null,
      started: false,
      deliveryStatus: 'disabled',
      insertedAt: timestamp,
      updatedAt: timestamp,
      ...changes,
    });
}

async function completionFixture(order: readonly [TurnOrder, TurnOrder]) {
  let agents: AgentsService;
  let nextId = 0;
  const errors: Array<Error> = [];
  const now = () => new Date(timestamp);
  const c = sessionFixture({
    autoStart: false,
    now,
    newTurnId: () => order[nextId++]?.id ?? `result${nextId}`,
    getAgent: (id) => sessionAgent(agents, id),
    onError: (error) => errors.push(error),
  });

  agents = createAgentsService({ repository: createAgentsRepository(c.database) });

  const sourceBot = agents.create({ name: 'Source' });
  const parentBot = agents.create({ name: 'Parent' });
  const childBot = agents.create({ name: 'Child' });
  const source = await c.sessions.createForAgent(sourceBot.id, { start: false });
  const destination = await c.sessions.createForAgent(parentBot.id, { start: false });
  const repository = createBotMessagesRepository(c.database);
  const row = messageRows(repository, source.id, sourceBot.id);
  const root = row({});
  const parent = row({
    id: 'parent',
    parentId: root.id,
    recipientId: parentBot.id,
    sessionId: destination.id,
    message: 'Synthesize both reports',
    deliveryStatus: 'pending',
  });
  // Insert in reverse child order; report delivery must follow SQLite, not rowid.
  for (const id of ['bChild', 'aChild']) {
    row({
      id,
      parentId: parent.id,
      sourceSessionId: destination.id,
      recipientId: childBot.id,
      sessionId: null,
      status: 'completed',
      deliveryStatus: 'pending',
      result: `Report ${id}`,
    });
  }

  completeInitialTurn(c.repository, destination.id, parent);

  const dependencies = {
    repository,
    agents: botAgents(agents),
    sessions: botSessions(c.sessions),
    now,
  };
  const messages = createBotMessages(dependencies);
  const close = async () => {
    await messages.stop();
    await c.close();
  };

  try {
    await messages.tick();
    // Set the persisted order independently of submission order.
    for (const turn of order) {
      c.database.sqlite
        .prepare('UPDATE session_turns SET inserted_at=? WHERE id=?')
        .run(turn.insertedAt, turn.id);
    }

    return {
      ...c,
      botRepository: repository,
      messages,
      dependencies,
      parent,
      source,
      destination,
      errors,
      close,
    };
  } catch (error) {
    await close();

    throw error;
  }
}

const cases = [
  {
    name: 'equal timestamps with BINARY IDs opposite to child and locale order',
    order: [
      { id: 'aContinuation', insertedAt: '2026-01-01T00:00:00.000Z' },
      { id: 'ZContinuation', insertedAt: '2026-01-01T00:00:00.000Z' },
    ],
  },
  {
    name: 'different milliseconds overriding ID order',
    order: [
      { id: 'ZContinuation', insertedAt: '2026-01-01T00:00:00.009Z' },
      { id: 'aContinuation', insertedAt: '2026-01-01T00:00:00.001Z' },
    ],
  },
] as const;

it('uses the admitted continuation for ancestry and reservation instead of the latest queued report', async () => {
  const c = await completionFixture(cases[1]!.order);

  try {
    const [active, queued] = c.repository.pendingTurns(c.destination.id);

    c.repository.claim(active!.id);
    c.repository.changeTurn(active!.id, { status: 'running' });

    const peerContext = c.sessions.peerContext;

    vi.spyOn(c.sessions, 'peerContext').mockImplementation((id) => ({
      ...peerContext(id),
      ...(id === c.destination.id ? { status: 'working' as const } : {}),
    }));

    const onMessageQueued = vi.fn();
    const service = createBotMessages({ ...c.dependencies, onMessageQueued });
    const before = c.botRepository.list();
    const sourceBot = c.sessions.get(c.source.id)!.agent_id;

    await expect(
      service.sendMessage(c.destination.id, {
        bot_ids: [String(sourceBot)],
        message: 'ancestor request',
      }),
    ).rejects.toThrow('ancestor');
    expect(c.botRepository.list()).toEqual(before);
    expect(onMessageQueued).not.toHaveBeenCalled();

    const child = (
      await service.sendMessage(c.destination.id, {
        bot_ids: ['3'],
        message: 'new child',
        rework: true,
      })
    ).messages[0]!;

    expect(child.parentId).toBe(c.parent.id);
    expect(c.botRepository.list({ parentId: null })).toHaveLength(1);
    expect(onMessageQueued).toHaveBeenCalledExactlyOnceWith(
      c.botRepository.get(child.messageId),
      expect.objectContaining({ id: active!.id, sourceKey: active!.source_key, status: 'running' }),
    );
    expect(c.sessions.getTurn(queued!.id)?.status).toBe('queued');
    expect(c.sessions.turns(c.destination.id)).toHaveLength(3);
    expect(c.errors).toEqual([]);
  } finally {
    await c.close();
  }
});

for (const observer of ['tick', 'recover', 'agent_settled'] as const) {
  it.each(cases)(`${observer} waits for the last continuation: $name`, async ({ order }) => {
    const c = await completionFixture(order);
    const submit = vi.spyOn(c.sessions, 'submitTurn');

    try {
      expect(
        c.botRepository.list({ parentId: c.parent.id }).map((row) => [row.id, row.deliveryStatus]),
      ).toEqual([
        ['aChild', 'consumed'],
        ['bChild', 'consumed'],
      ]);

      const queued = c.repository.pendingTurns(c.destination.id);

      expect(queued.map((turn) => turn.id)).toEqual([order[1].id, order[0].id]);
      expect(queued.map((turn) => turn.source_key)).toEqual([
        'bot-result:bChild',
        'bot-result:aChild',
      ]);

      const earlier = queued[0]!;
      const later = queued[1]!;

      expect(c.repository.claim(earlier.id)?.status).toBe('dispatching');

      c.repository.changeTurn(earlier.id, {
        status: 'completed',
        result: answer('Incomplete synthesis'),
      });

      const observe = async () => {
        if (observer === 'tick') return c.messages.tick();
        if (observer === 'recover') return createBotMessages(c.dependencies).recover();

        const generation = c.sessions.peerContext(c.destination.id).generation;

        await c.messages.onSessionEvent(c.destination.id, generation, { type: 'agent_start' });
        await c.messages.onSessionEvent(c.destination.id, generation, { type: 'agent_settled' });
      };

      await observe();

      expect(c.sessions.getTurn(later.id)?.status).toBe('queued');
      expect(c.botRepository.get(c.parent.id)).toMatchObject({
        status: 'running',
        deliveryStatus: 'pending',
      });
      expect(c.sessions.bySource(`bot-result:${c.parent.id}`)).toBeNull();

      await c.messages.tick();

      expect(c.sessions.bySource(`bot-result:${c.parent.id}`)).toBeNull();
      expect(c.repository.claim(later.id)?.status).toBe('dispatching');

      await observe();

      expect(c.botRepository.get(c.parent.id)?.status).toBe('running');

      c.repository.changeTurn(later.id, {
        status: 'completed',
        result: answer('Final synthesis of both reports'),
      });
      await observe();
      await c.messages.tick();

      expect(c.botRepository.get(c.parent.id)).toMatchObject({
        status: 'completed',
        deliveryStatus: 'consumed',
        result: JSON.stringify(answer('Final synthesis of both reports')),
      });

      await c.messages.recover();
      await c.messages.tick();
      await observe();
      await c.messages.tick();

      const reports = c.repository.turns(c.source.id);

      expect(reports).toHaveLength(1);
      expect(reports[0]).toMatchObject({
        source_kind: 'bot_result',
        source_key: `bot-result:${c.parent.id}`,
      });
      expect(reports[0]!.input.message).toContain('Final synthesis of both reports');
      expect(reports[0]!.input.message).not.toContain('Incomplete synthesis');
      expect(submit).toHaveBeenCalledExactlyOnceWith(
        c.source.id,
        `bot-result:${c.parent.id}`,
        'bot_result',
        reports[0]!.input,
      );
      expect(c.errors).toEqual([]);
    } finally {
      await c.close();
    }
  });
}
