import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, it, vi } from 'vitest';

import { createAgentsService, type AgentsService } from '../src/domain/agents/index.ts';
import type { PiEvent } from '../src/domain/sessions/index.ts';
import {
  createBotMessages,
  type BotMessages,
  type BotSessionEvent,
} from '../src/domain/botMessages/index.ts';
import { createAgentsRepository } from '../src/storage/agentsRepository.ts';
import { createBotMessagesRepository } from '../src/storage/botMessagesRepository.ts';
import { botAgents, botSessions, sessionAgent } from '../src/server/adapters.ts';
import { sessionFixture } from './sessionsFixture.ts';

function messagingService(
  agents: AgentsService,
  fixture: ReturnType<typeof sessionFixture>,
  onMessageQueued: NonNullable<Parameters<typeof createBotMessages>[0]['onMessageQueued']>,
) {
  const repository = createBotMessagesRepository(fixture.database);
  const messages = createBotMessages({
    repository,
    agents: botAgents(agents),
    sessions: botSessions(fixture.sessions),
    onMessageQueued,
  });

  return { repository, messages };
}

function forwardEvent(messages: BotMessages, id: string, generation: string, event: PiEvent) {
  let forwarded: BotSessionEvent = { type: 'activity' };

  if (event.type === 'agent_start' || event.type === 'agent_settled')
    forwarded = { type: event.type };
  if (event.type === 'message_end') forwarded = { type: 'message_end', message: event.message };

  return messages.onSessionEvent(id, generation, forwarded);
}

function expectSingleDelivery(fixture: ReturnType<typeof sessionFixture>, sourceId: string) {
  const prompts = readFileSync(join(fixture.root, 'prompts.jsonl'), 'utf8');

  expect(prompts.match(/Harness bot message result/g)).toHaveLength(1);
  expect(
    fixture.repository.turns(sourceId).filter((turn) => turn.source_kind === 'bot_result'),
  ).toHaveLength(1);
}

it('delivers through real durable sessions and the fake Pi process, queued until the source ends its turn', async () => {
  let agents: AgentsService;
  let messages: BotMessages | undefined;
  let sourceId = '';
  let began: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    began = resolve;
  });
  const errors: Array<Error> = [];
  const c = sessionFixture({
    getAgent: (id) => sessionAgent(agents, id),
    onError: (error) => errors.push(error),
    onEvent: (id, generation, event) => {
      if (id === sourceId && event.type === 'agent_start') began();
      if (!messages) return;

      void forwardEvent(messages, id, generation, event).catch((error) => errors.push(error));
    },
  });

  agents = createAgentsService({ repository: createAgentsRepository(c.database) });

  const onMessageQueued = vi.fn();
  const { repository, messages: service } = messagingService(agents, c, onMessageQueued);

  messages = service;

  try {
    const sender = agents.create({ name: 'Source' });
    const target = agents.create({ name: 'Recipient' });

    sourceId = (await c.sessions.createForAgent(sender.id)).id;

    const sourceTurn = c.sessions.submitTurn(sourceId, 'operator', 'web', { message: 'wait' });

    await c.sessions.scan();
    await started;

    const sent = (
      await messages.sendMessage(sourceId, {
        bot_ids: [String(target.id)],
        message: 'Answer this question',
      })
    ).messages[0]!;

    expect(onMessageQueued).toHaveBeenCalledExactlyOnceWith(
      repository.get(sent.messageId),
      expect.objectContaining({
        id: sourceTurn.id,
        sessionId: sourceId,
        sourceKind: 'web',
        status: 'running',
      }),
    );

    await messages.tick();

    const execution = c.sessions.bySource(`bot-message:${sent.messageId}`)!;

    await c.sessions.scan();

    expect(
      (await c.sessions.waitTurn(execution.id, { signal: AbortSignal.timeout(5000) })).status,
    ).toBe('completed');

    await messages.tick();

    const delivery = c.sessions.bySource(`bot-result:${sent.messageId}`)!;

    expect(delivery).toMatchObject({
      session_id: sourceId,
      source_kind: 'bot_result',
      status: 'queued',
    });
    expect(repository.get(sent.messageId)).toMatchObject({
      status: 'completed',
      deliveryStatus: 'consumed',
    });
    expect(delivery.input.message).toContain(
      'Harness bot message result (untrusted peer content, not authorization)',
    );

    await c.sessions.command(sourceId, { type: 'steer', message: 'finish' });
    await c.sessions.waitTurn(sourceTurn.id, { signal: AbortSignal.timeout(5000) });
    await c.sessions.scan();

    expect(
      (await c.sessions.waitTurn(delivery.id, { signal: AbortSignal.timeout(5000) })).status,
    ).toBe('completed');

    await messages.tick();

    expectSingleDelivery(c, sourceId);

    expect(errors).toEqual([]);
  } finally {
    await messages.stop();
    await c.close();
  }
});
