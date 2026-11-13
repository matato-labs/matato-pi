import type { Provider, Snapshot } from '../../src/shared/apiTypes.ts';
import {
  connectIntegration,
  conversationFor,
  outgoingMessages,
  receiveMessage,
  test,
} from '../support/channels/fixtures.ts';

const providers: Array<Provider> = ['telegram', 'discord'];

test.concurrent.for(providers)(
  '%s disconnect revokes an in-flight reply before the same route reconnects',
  { timeout: 15_000 },
  async (provider, { channelBed: bed, expect }) => {
    bed.pi.configure({
      turns: [
        {
          hold: true,
          text: 'This stale reply must not be delivered.',
          events: [
            { type: 'extension_ui_request', id: 'confirm', method: 'confirm', title: 'Continue?' },
          ],
        },
        { text: 'This reply belongs to the new connection.' },
      ],
    });
    const connection = await connectIntegration(bed, provider);
    const session = await conversationFor(bed, connection);
    const path = `/api/ui/sessions/${session.id}`;
    await receiveMessage(bed, provider);
    await expect
      .poll(async () => (await bed.json<Snapshot>(`${path}/snapshot`)).view.dialog, {
        timeout: 5000,
      })
      .toMatchObject({ id: 'confirm' });

    const disconnected = await bed.request(`/api/ui/connections/${connection.id}/disconnect`, {
      method: 'POST',
    });
    const resumed = await bed.request(`${path}/respond`, {
      method: 'POST',
      json: { type: 'extension_ui_response', id: 'confirm', confirmed: true },
    });

    expect(disconnected.status).toBe(204);
    expect(resumed.status).toBe(204);
    await expect
      .poll(async () => (await bed.json<Snapshot>(`${path}/snapshot`)).view.status, {
        timeout: 5000,
      })
      .toBe('settled');
    const reconnected = await connectIntegration(bed, provider);
    expect(reconnected.id).toBe(connection.id);
    expect(reconnected.epoch).toBeGreaterThan(connection.epoch);
    await receiveMessage(bed, provider, { id: 2 });

    await expect.poll(() => outgoingMessages(bed, provider), { timeout: 5000 }).toHaveLength(1);
    expect(outgoingMessages(bed, provider)[0].body).toMatchObject(
      provider === 'telegram'
        ? { chat_id: '42', text: 'This reply belongs to the new connection.' }
        : { content: 'This reply belongs to the new connection.' },
    );
    expect(bed.pi.commands().filter((command) => command.type === 'prompt')).toHaveLength(2);
  },
);
