import { expect, it } from 'vitest';

import { createBotMessages } from '../src/domain/botMessages/index.ts';
import { fixture } from './botMessagesFixture.ts';

it.each(['sending', 'consumed'] as const)(
  'disables %s delivery if its persisted source key belongs to a different session',
  async (deliveryStatus) => {
    const c = fixture();
    const sent = await c.send();

    await c.service.tick();
    await c.complete(sent.messageId);

    const result = c.sessions.turnBySource(`bot-result:${sent.messageId}`)!;

    result.sessionId = c.sessions.createForAgent(3);
    c.repo.update(sent.messageId, { deliveryStatus });

    const worker = createBotMessages(c.dependencies);

    await worker.recover();
    await worker.tick();

    expect(c.repo.get(sent.messageId)!.deliveryStatus).toBe('disabled');
    expect(c.sessions.submitted).toHaveLength(2);
  },
);

it('fails conflicting execution source ownership at recovery without poisoning other work', async () => {
  const c = fixture();
  const sent = await c.send('conflict', { reply: 'none' });

  await c.service.tick();

  const turn = c.sessions.turnBySource(`bot-message:${sent.messageId}`)!;

  turn.sessionId = c.sessions.createForAgent(3);

  const worker = createBotMessages(c.dependencies);

  await worker.recover();

  expect(c.repo.get(sent.messageId)).toMatchObject({
    status: 'failed',
    result: 'Turn source key already used for different input',
  });
  expect(c.sessions.submitted).toHaveLength(1);
});
