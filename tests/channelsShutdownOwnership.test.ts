import { afterEach, expect, it, vi } from 'vitest';

import { channelsFixture } from './channelsFixture.js';

let fixture: ReturnType<typeof channelsFixture> | undefined;
let restore = () => {};

afterEach(async () => {
  restore();
  fixture?.stopAdapter.mockResolvedValue();
  await fixture?.close();
});

it('provider failure notification cannot discard a rejected stop before owner shutdown retries it', async () => {
  const value = channelsFixture();

  fixture = value;
  value.stopAdapter.mockRejectedValue(new Error('Fixture stop is unconfirmed'));

  const connection = await value.online();

  value.start.mock.calls[0]![2].failed?.('fixtureFailure');

  await expect.poll(() => value.stopAdapter.mock.calls.length).toBe(1);
  expect(value.channels.status(connection.id)?.state).toBe('blocked');
  await expect(value.channels.close()).rejects.toThrow('channel_stop_unconfirmed');
  expect(value.stopAdapter).toHaveBeenCalledTimes(2);

  value.stopAdapter.mockResolvedValue();
  await value.channels.close();

  expect(value.stopAdapter).toHaveBeenCalledTimes(3);
});

it('successful adapter cleanup does not reopen admission while another channel worker stop is still unconfirmed', async () => {
  const stop = vi.fn(async () => {});

  restore = () => stop.mockResolvedValue();

  const value = channelsFixture({
    createMedia: () => ({
      prepare: async () => {},
      recover: async () => {},
      flush: async () => {},
      stop,
    }),
  });

  fixture = value;
  stop.mockRejectedValue(new Error('Fixture media stop failed'));

  const first = value.channels.close();

  expect(value.channels.stop()).toBe(first);
  await expect(first).rejects.toThrow('channel_stop_unconfirmed');
  expect(() => value.channels.start()).toThrow('channel_stop_unconfirmed');

  stop.mockResolvedValue();
  await value.channels.close();
  await value.channels.start();

  expect(stop).toHaveBeenCalledTimes(2);
});
