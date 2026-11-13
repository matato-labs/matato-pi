import { vi } from 'vitest';

import {
  connectIntegration,
  outgoingMessages,
  receiveMessage,
  test,
} from '../../support/channels/fixtures.ts';

import type { ChannelConnection, ChannelTestBed } from '../../support/channels/fixtures.ts';

async function gatewayReady(bed: ChannelTestBed, count: number) {
  return vi.waitFor(
    () => {
      const connections = bed.provider.discord.connections;
      const connection = connections.at(-1);

      if (
        connections.length !== count ||
        !connection?.active ||
        !(connection.identified || connection.resumed) ||
        !connection.heartbeatAcks
      )
        throw new Error('Expected a new authenticated gateway with a heartbeat acknowledgment');

      return connection;
    },
    { timeout: 15_000, interval: 25 },
  );
}

test.concurrent(
  'Discord resumes after transport loss and requested reconnect without replaying events',
  { timeout: 30_000 },
  async ({ channelBed: bed, expect }) => {
    const replies = [
      'Before transport loss.',
      'After transport loss.',
      'After requested reconnect.',
    ];
    bed.pi.configure({ turns: replies.map((text) => ({ text })) });
    await connectIntegration(bed, 'discord');
    const first = await gatewayReady(bed, 1);
    await receiveMessage(bed, 'discord');
    await expect.poll(() => outgoingMessages(bed, 'discord'), { timeout: 5000 }).toHaveLength(1);

    bed.provider.discord.disconnect();

    const resumed = await gatewayReady(bed, 2);
    expect(first.active).toBe(false);
    expect(resumed).toMatchObject({
      identified: false,
      resumed: true,
      sessionId: first.sessionId,
      resumeSequence: first.sequence,
    });
    await receiveMessage(bed, 'discord');
    await receiveMessage(bed, 'discord', { id: 2 });
    await expect.poll(() => outgoingMessages(bed, 'discord'), { timeout: 5000 }).toHaveLength(2);

    bed.provider.discord.requestReconnect();

    const requested = await gatewayReady(bed, 3);
    expect(resumed.active).toBe(false);
    expect(requested).toMatchObject({
      identified: false,
      resumed: true,
      sessionId: first.sessionId,
      resumeSequence: resumed.sequence,
    });
    await receiveMessage(bed, 'discord', { id: 2 });
    await receiveMessage(bed, 'discord', { id: 3 });
    await expect.poll(() => outgoingMessages(bed, 'discord'), { timeout: 5000 }).toHaveLength(3);
    expect(outgoingMessages(bed, 'discord').map((request) => request.body.content)).toEqual(
      replies,
    );
    expect(outgoingMessages(bed, 'discord').map((request) => request.path)).toEqual(
      replies.map(() => '/channels/42/messages'),
    );
    expect(bed.pi.commands().filter((command) => command.type === 'prompt')).toHaveLength(3);
  },
);

test.concurrent(
  'Discord reconnects and resumes when a real heartbeat acknowledgment is missing',
  { timeout: 25_000 },
  async ({ channelBed: bed, expect }) => {
    bed.pi.configure({
      turns: [{ text: 'Before the missed ACK.' }, { text: 'After the missed ACK.' }],
    });
    await connectIntegration(bed, 'discord');
    const first = await gatewayReady(bed, 1);
    await receiveMessage(bed, 'discord');
    await expect.poll(() => outgoingMessages(bed, 'discord'), { timeout: 5000 }).toHaveLength(1);

    bed.provider.discord.dropHeartbeatAcks();

    await expect.poll(() => first.droppedHeartbeatAcks, { timeout: 5000 }).toBeGreaterThan(0);
    const resumed = await gatewayReady(bed, 2);
    expect(first.active).toBe(false);
    expect(first.heartbeats).toBe(first.heartbeatAcks + first.droppedHeartbeatAcks);
    expect(resumed).toMatchObject({
      identified: false,
      resumed: true,
      sessionId: first.sessionId,
      resumeSequence: first.sequence,
      droppedHeartbeatAcks: 0,
    });
    await receiveMessage(bed, 'discord', { id: 2 });

    await expect.poll(() => outgoingMessages(bed, 'discord'), { timeout: 5000 }).toHaveLength(2);
    expect(outgoingMessages(bed, 'discord').map((request) => request.body.content)).toEqual([
      'Before the missed ACK.',
      'After the missed ACK.',
    ]);
    expect(bed.pi.commands().filter((command) => command.type === 'prompt')).toHaveLength(2);
  },
);

test.concurrent(
  'fatal Discord close codes block retries while Telegram continues through its own backoff',
  { timeout: 30_000 },
  async ({ channelBed: bed, expect }) => {
    const witness = 'Telegram survives a fatal Discord close.';
    bed.pi.configure({ turns: [{ text: witness }, { text: witness }] });
    const discord = await connectIntegration(bed, 'discord');
    await connectIntegration(bed, 'telegram');

    for (const [index, code] of [4004, 4014].entries()) {
      if (index)
        expect(
          (await bed.request(`/api/ui/connections/${discord.id}/connect`, { method: 'POST' }))
            .status,
        ).toBe(204);
      const connection = await gatewayReady(bed, index + 1);

      bed.provider.discord.closeWithCode(code);

      await expect
        .poll(
          async () => {
            const { connections } = await bed.json<{ connections: Array<ChannelConnection> }>(
              '/api/ui/connections',
            );

            return connections.find((entry) => entry.id === discord.id)?.state;
          },
          { timeout: 5000 },
        )
        .toBe('blocked');
      await expect.poll(() => connection.active, { timeout: 5000 }).toBe(false);
      // A successful retry after four seconds witnesses more than the gateway's first backoff.
      bed.provider.replyOnce('telegram', '/sendMessage', {
        status: 429,
        body: { ok: false, parameters: { retry_after: 4 } },
      });
      const witnessStarted = performance.now();
      await receiveMessage(bed, 'telegram', { id: index + 1 });
      await expect
        .poll(() => outgoingMessages(bed, 'telegram'), { timeout: 15_000 })
        .toHaveLength((index + 1) * 2);
      expect(performance.now() - witnessStarted).toBeGreaterThanOrEqual(4000);
      const messages = outgoingMessages(bed, 'telegram');
      expect(messages.at(-1)).toEqual(messages.at(-2));
      expect(messages.at(-1)?.body).toMatchObject({ chat_id: '42', text: witness });
      expect(bed.provider.discord.connections).toHaveLength(index + 1);
      expect(bed.provider.discord.connections.every((entry) => !entry.active)).toBe(true);
      expect(outgoingMessages(bed, 'discord')).toEqual([]);
    }
    expect(bed.pi.commands().filter((command) => command.type === 'prompt')).toHaveLength(2);
  },
);
