import { existsSync } from 'node:fs';

import { expect, test } from 'vitest';

import {
  deletionChannelFixture,
  relatedOutputFixture,
  gate,
} from './agentDeletionChannelFixtures.js';

test('internal deletion returns while an unrelated authorized Discord send stays held', async () => {
  const f = await deletionChannelFixture();
  const entered = gate();
  const release = gate();
  let aborted = false;

  f.send.mockImplementation(async ({ signal }) => {
    signal.addEventListener('abort', () => {
      aborted = true;
    });
    entered.resolve();
    await release.promise;

    return { state: 'sent', messageKey: 'survived' };
  });
  const connection = await f.channels.saveIntegration('discord', 'keep-secret', ['sender']);
  const delivery = f.delivery(connection);
  const target = f.services.agents.create({ name: 'Delete unrelated' });
  const caller = f.services.agents.create({ name: 'Caller' });
  const session = await f.services.sessions.createForAgent(caller.id);
  const context = f.services.sessions.peerContext(session.id);
  const token = f.services.bridge.issue(session.id, caller.id, context.generation);
  const sending = f.channels.tick();

  await entered.promise;
  let completed = false;
  const deleting = f.app
    .inject({
      method: 'DELETE',
      url: `/api/internal/agents/${target.id}`,
      headers: { authorization: `Bearer ${token}`, 'x-matato-pi-session': session.id },
    })
    .then((response) => {
      completed = true;
      return response;
    });

  try {
    await expect.poll(() => completed, { timeout: 1000 }).toBe(true);
    expect((await deleting).statusCode).toBe(204);
    expect(f.services.agents.get(target.id)).toBeNull();
    expect(f.channelRepository.getDelivery(delivery.id)?.parts[0]?.state).toBe('sending');
    expect(f.channels.status(connection.id)?.state).toBe('connected');
    expect(aborted).toBe(false);
  } finally {
    release.resolve();
    await Promise.all([sending, deleting]);
  }

  expect(f.channelRepository.getDelivery(delivery.id)?.state).toBe('sent');
  expect(f.channelRepository.getDelivery(delivery.id)?.parts[0]?.message_key).toBe('survived');
});

test.each(['connection', 'binding', 'turn', 'bot-result'] as const)(
  'deletion drains related %s output before removal, without draining the survivor send',
  async (scope) => {
    const f = await relatedOutputFixture(scope);
    const { owner, source, related, survivor } = f;
    const relatedEntered = gate();
    const survivorEntered = gate();
    const relatedRelease = gate();
    const survivorRelease = gate();
    let aborted = false;
    let survivorAborted = false;

    f.send.mockImplementation(async ({ delivery, signal }) => {
      if (delivery.source_key === 'explicit:keep') {
        signal.addEventListener('abort', () => {
          survivorAborted = true;
        });
        survivorEntered.resolve();
        await survivorRelease.promise;

        return { state: 'sent', messageKey: 'survived' };
      }
      signal.addEventListener('abort', () => {
        aborted = true;
      });
      relatedEntered.resolve();
      await relatedRelease.promise;

      return { state: 'sent', messageKey: 'related' };
    });
    const sending = f.channels.tick();

    await Promise.all([relatedEntered.promise, survivorEntered.promise]);
    let completed = false;
    const deleting = f.deleteAgent(owner.id).then(() => {
      completed = true;
    });

    try {
      await expect.poll(() => aborted).toBe(true);
      await expect
        .poll(() => f.channelRepository.getDelivery(related.id)?.parts[0]?.state)
        .toBe('uncertain');
      expect(completed).toBe(false);
      expect(f.services.agents.get(owner.id)).not.toBeNull();
      expect(f.services.sessions.get(source.id)).not.toBeNull();
      expect(existsSync(source.session_file!)).toBe(true);
      expect(f.channelRepository.getDelivery(related.id)).toBeDefined();

      relatedRelease.resolve();
      await expect.poll(() => completed, { timeout: 1000 }).toBe(true);
      await deleting;
      expect(f.services.agents.get(owner.id)).toBeNull();
      expect(existsSync(source.session_file!)).toBe(false);
      expect(f.channelRepository.getDelivery(related.id)).toBeUndefined();
      expect(f.channelRepository.getDelivery(survivor.id)?.parts[0]?.state).toBe('sending');
      expect(survivorAborted).toBe(false);
    } finally {
      relatedRelease.resolve();
      survivorRelease.resolve();
      await Promise.all([sending, deleting]);
    }

    expect(f.channelRepository.getDelivery(survivor.id)?.state).toBe('sent');
    expect(f.channelRepository.getDelivery(survivor.id)?.parts[0]?.message_key).toBe('survived');
  },
);
