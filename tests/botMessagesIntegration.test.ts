import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createAgentsService, type AgentsService } from '../src/domain/agents/index.js';
import {
  createBotMessages,
  type BotMessages,
  type BotSessionEvent,
} from '../src/domain/botMessages/index.js';
import { createAgentsRepository } from '../src/storage/agentsRepository.js';
import { createBotMessagesRepository } from '../src/storage/botMessagesRepository.js';
import { botAgents, botSessions, sessionAgent } from '../src/server/adapters.js';
import { sessionFixture } from './sessionsFixture.js';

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
      let forwarded: BotSessionEvent = { type: 'activity' };
      if (event.type === 'agent_start' || event.type === 'agent_settled')
        forwarded = { type: event.type };
      if (event.type === 'message_end') forwarded = { type: 'message_end', message: event.message };
      void messages.onSessionEvent(id, generation, forwarded).catch((error) => errors.push(error));
    },
  });
  agents = createAgentsService({ repository: createAgentsRepository(c.database) });
  const repository = createBotMessagesRepository(c.database);
  const onMessageQueued = vi.fn();
  messages = createBotMessages({
    repository,
    agents: botAgents(agents),
    sessions: botSessions(c.sessions),
    onMessageQueued,
  });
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
    const prompts = readFileSync(join(c.root, 'prompts.jsonl'), 'utf8');
    expect(prompts.match(/Harness bot message result/g)).toHaveLength(1);
    expect(
      c.repository.turns(sourceId).filter((turn) => turn.source_kind === 'bot_result'),
    ).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally {
    await messages.stop();
    await c.close();
  }
});
