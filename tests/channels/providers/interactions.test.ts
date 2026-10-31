import { describe, expect, it, vi } from 'vitest';

import { DiscordHttp } from '../../../src/channel/discord/http.js';
import type { DiscordFetch } from '../../../src/channel/discord/http.js';
import { DiscordInteractions } from '../../../src/channel/discord/interactions.js';
import { connection, savedEvent, sink } from './fixtures.js';

const base = 1_700_000_000_000;
const signal = new AbortController().signal;

function payload(name = 'status', time = base + 1) {
  return {
    id: String(BigInt(time - 1_420_070_400_000) << 22n),
    channel_id: '20',
    member: { user: { id: '7' } },
    token: 'private',
    type: 2,
    data: { name },
  };
}

describe('Discord interaction deadlines and one-shot ACKs', () => {
  it('ACKs before admission and never persists credentials or retries duplicates', async () => {
    let now = base;
    const order: Array<string> = [];
    const fetch = vi.fn<DiscordFetch>(async () => {
      order.push('ack');

      return new Response(null, { status: 204 });
    });
    const interactions = new DiscordInteractions(new DiscordHttp(fetch), () => now);
    const receiver = sink();

    receiver.receive = vi.fn(async (event) => {
      order.push('receive');

      return savedEvent(event);
    });
    now++;

    expect(await interactions.handle(connection(), payload(), receiver, signal)).toBe('answered');
    expect(order).toEqual(['ack', 'receive']);
    expect(receiver.receive).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: {
          interaction_id: payload().id,
          interaction_type: 2,
          gateway_ack_state: 'answered',
        },
      }),
    );
    expect(JSON.stringify(vi.mocked(receiver.receive).mock.calls)).not.toContain('private');
    expect(await interactions.handle(connection(), payload(), receiver, signal)).toBe('duplicate');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1].body))).toMatchObject({
      type: 4,
      data: { flags: 64, allowed_mentions: { parse: [] } },
    });
  });

  it('refuses uncertain, expired, pre-restart and unauthorized attempts without replay', async () => {
    let now = base;
    const fetch = vi.fn<DiscordFetch>().mockResolvedValue(new Response(null, { status: 503 }));
    const interactions = new DiscordInteractions(new DiscordHttp(fetch), () => now);
    const receiver = sink();

    now++;

    expect(await interactions.handle(connection(), payload(), receiver, signal)).toBe('uncertain');
    expect(await interactions.handle(connection(), payload(), receiver, signal)).toBe('duplicate');
    expect(await interactions.handle(connection(), payload('status', base), receiver, signal)).toBe(
      'expired',
    );
    expect(
      await interactions.handle(
        connection(),
        { ...payload(), member: { user: { id: '666' } } },
        receiver,
        signal,
      ),
    ).toBe('forbidden');

    now += 3001;

    expect(await interactions.handle(connection(), payload(), receiver, signal)).toBe('expired');
    expect(receiver.receive).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('acknowledges unsupported commands and autocomplete without admitting turns', async () => {
    let now = base;
    const fetch = vi
      .fn<DiscordFetch>()
      .mockImplementation(async () => new Response(null, { status: 204 }));
    const interactions = new DiscordInteractions(new DiscordHttp(fetch), () => now);
    const receiver = sink();

    now++;

    expect(await interactions.handle(connection(), payload('unsupported'), receiver, signal)).toBe(
      'unsupported',
    );

    now++;

    expect(
      await interactions.handle(
        connection(),
        { ...payload('status', now), type: 4 },
        receiver,
        signal,
      ),
    ).toBe('unsupported');
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1].body))).toEqual({
      type: 8,
      data: { choices: [] },
    });
    expect(receiver.receive).not.toHaveBeenCalled();
  });
});
