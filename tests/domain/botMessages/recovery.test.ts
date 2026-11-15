import { vi } from 'vitest';

import { BotTurnRejectedError, createBotMessages } from '../../../src/domain/botMessages/index.ts';
import { domainTest, type BotDomainFixture } from '../../support/bots/domainFixture.ts';

async function finishRecipient(bots: BotDomainFixture) {
  const receipt = (await bots.send()).messages[0];
  await bots.service.tick();
  const turn = bots.repositories.sessions.bySource(`bot-message:${receipt.messageId}`)!;
  bots.repositories.sessions.changeTurn(
    turn.id,
    {
      status: 'completed',
      result: { role: 'assistant', content: 'Museum opening hours.', stopReason: 'stop' },
    },
    ['queued'],
  );
  return receipt;
}

domainTest.concurrent(
  'recovers a persisted bot_result when its delivery acknowledgement cannot be saved',
  async ({ bots, expect }) => {
    const receipt = await finishRecipient(bots);
    const repository = bots.repositories.botMessages;
    const update = repository.update;
    const blocked = vi.spyOn(repository, 'update').mockImplementation((id, changes) => {
      // A stopped process cannot save either acknowledgement or the fallback uncertainty marker.
      if (['consumed', 'uncertain'].includes(changes.deliveryStatus ?? ''))
        throw new Error('Process stopped before acknowledgement');
      return update(id, changes);
    });
    expect(bots.repositories.sessions.bySource(`bot-result:${receipt.messageId}`)).toBeNull();

    await expect(bots.service.tick()).rejects.toThrow('Process stopped before acknowledgement');

    const result = bots.repositories.sessions.bySource(`bot-result:${receipt.messageId}`)!;
    expect(result).toMatchObject({ source_kind: 'bot_result', status: 'queued' });
    expect(result.input.message).toContain('Museum opening hours.');
    expect(repository.get(receipt.messageId)).toMatchObject({
      status: 'completed',
      deliveryStatus: 'sending',
    });
    expect(bots.sessions.submitTurn).toHaveBeenCalledTimes(2);
    blocked.mockRestore();
    const recovered = createBotMessages(bots.dependencies);

    await recovered.recover();

    expect(repository.get(receipt.messageId)).toMatchObject({
      status: 'completed',
      deliveryStatus: 'consumed',
    });
    expect(bots.repositories.sessions.bySource(result.source_key)).toEqual(result);
    await recovered.tick();
    await recovered.recover();
    await recovered.tick();

    expect(bots.sessions.submitTurn).toHaveBeenCalledTimes(2);
    expect(
      bots.repositories.sessions
        .turns()
        .map((turn) => turn.source_kind)
        .sort(),
    ).toEqual(['bot_message', 'bot_result', 'web']);
    expect(bots.repositories.sessions.bySource(result.source_key)).toEqual(result);
    expect(repository.get(receipt.messageId)!.deliveryStatus).toBe('consumed');
  },
);

domainTest.concurrent.for(['definite rejection', 'ambiguous transport failure'] as const)(
  'result delivery after %s retries only when non-admission is certain',
  async (failure, { bots, expect }) => {
    const receipt = await finishRecipient(bots);
    const definite = failure === 'definite rejection';
    const error = definite
      ? new BotTurnRejectedError('Admission queue full')
      : new Error('Socket closed after writing');
    vi.mocked(bots.sessions.submitTurn).mockImplementationOnce(() => {
      throw error;
    });

    await bots.service.tick();

    const repository = bots.repositories.botMessages;
    const key = `bot-result:${receipt.messageId}`;
    expect(repository.get(receipt.messageId)).toMatchObject({
      status: 'completed',
      deliveryStatus: definite ? 'pending' : 'uncertain',
      result: expect.stringContaining('Museum opening hours.'),
    });
    expect(bots.repositories.sessions.bySource(key)).toBeNull();
    expect(bots.sessions.submitTurn).toHaveBeenCalledTimes(2);
    const recovered = createBotMessages(bots.dependencies);

    await recovered.recover();
    await recovered.tick();
    await recovered.recover();
    await recovered.tick();

    expect(repository.get(receipt.messageId)!.deliveryStatus).toBe(
      definite ? 'consumed' : 'uncertain',
    );
    const results = bots.repositories.sessions
      .turns()
      .filter((turn) => turn.source_kind === 'bot_result');
    expect(results).toHaveLength(definite ? 1 : 0);
    if (definite) {
      expect(results[0]).toMatchObject({ source_key: key, status: 'queued' });
      expect(results[0].input.message).toContain('Museum opening hours.');
    }
    expect(bots.sessions.submitTurn).toHaveBeenCalledTimes(definite ? 3 : 2);
    expect(
      bots.repositories.sessions.turns().filter((turn) => turn.source_kind === 'bot_message'),
    ).toHaveLength(1);
  },
);
