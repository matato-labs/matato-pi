import { expect, it, vi } from 'vitest';

import { fixture } from './botMessagesFixture.js';

it('coalesces streaming activity while preserving terminal events', async () => {
  const c = fixture();
  const sent = await c.send('held', { reply: 'none' });

  await c.service.tick();

  const key = `bot-message:${sent.messageId}`;

  c.sessions.startTurn(key);

  const session = c.repo.get(sent.messageId)!.sessionId!;
  const generation = c.sessions.peerContext(session)!.generation;
  const peer = vi.spyOn(c.sessions, 'peerContext');

  await Promise.all(
    Array.from({ length: 1000 }, () =>
      c.service.onSessionEvent(session, generation, { type: 'activity' }),
    ),
  );

  expect(peer).toHaveBeenCalledTimes(1);

  await c.service.onSessionEvent(session, generation, { type: 'agent_start' });
  c.sessions.finish(key, { role: 'assistant', content: 'finished' });
  await c.service.onSessionEvent(session, generation, { type: 'agent_settled' });

  expect(c.repo.get(sent.messageId)).toMatchObject({
    status: 'completed',
    result: JSON.stringify({ role: 'assistant', content: 'finished' }),
  });
});
