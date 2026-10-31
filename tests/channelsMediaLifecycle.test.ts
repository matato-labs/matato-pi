import { afterEach, expect, it, vi } from 'vitest';

import { channelEvent, channelsFixture } from './channelsFixture.js';

let fixture: ReturnType<typeof channelsFixture> | undefined;

afterEach(async () => {
  await fixture?.close();
});

function setup() {
  const cleanup = vi.fn<(id: number) => Promise<void>>(async () => {});

  fixture = channelsFixture({
    createMedia: () => ({
      prepare: async () => {},
      recover: async () => {},
      flush: async () => {},
      stop: async () => {},
      cleanup,
    }),
  });

  return { fixture, cleanup };
}

it('cleans retained documents on revocation even after their events completed', async () => {
  const { fixture: owner, cleanup } = setup();
  const connection = await owner.online();
  const event = await owner.channels.receiveEvent(connection.id, connection.epoch, channelEvent());

  owner.repository.updateEvent(event.id, {
    state: 'completed',
    media_artifacts: { retained: true },
  });
  await owner.channels.disconnect(connection.id);

  expect(cleanup).toHaveBeenCalledWith(event.id);
  expect(owner.repository.getEvent(event.id)?.state).toBe('completed');
});

it('cleans retired binding documents on reset without rewriting terminal history', async () => {
  const { fixture: owner, cleanup } = setup();
  const connection = await owner.online();
  const event = await owner.channels.receiveEvent(connection.id, connection.epoch, channelEvent());

  owner.repository.updateEvent(event.id, {
    state: 'completed',
    media_artifacts: { retained: true },
  });
  owner.channels.resetBinding(event.binding_id!, event.binding_epoch!);

  expect(cleanup).toHaveBeenCalledWith(event.id);
  expect(owner.repository.getEvent(event.id)?.state).toBe('completed');
});
