import type { Provider } from '../../../src/shared/apiTypes.ts';
import {
  connectIntegration,
  test,
  type ChannelConnection,
} from '../../support/channels/fixtures.ts';
import { discordToken, telegramToken } from '../../support/channels/providerServer.ts';

const providers: Array<Provider> = ['telegram', 'discord'];

test.concurrent.for(providers)(
  '%s connections retain credentials, reconnect, and revoke them on deletion',
  async (provider, { channelBed: bed, expect }) => {
    const token = provider === 'telegram' ? telegramToken : discordToken;
    const saved = await connectIntegration(bed, provider);
    const path = `/api/ui/connections/${saved.id}`;
    expect(saved).toMatchObject({
      state: 'connected',
      provider,
      bot_id: '9000',
      credentials_configured: true,
    });

    const changed = await bed.json<{ connection: ChannelConnection }>(path, {
      method: 'PATCH',
      json: { provider, bot_token: '', allowed_sender_ids: ['42', '42', '43'] },
    });

    expect(changed.connection).toMatchObject({
      id: saved.id,
      agent_id: saved.agent_id,
      allowed_sender_ids: ['42', '43'],
      credentials_configured: true,
    });
    expect(changed.connection.epoch).toBeGreaterThan(saved.epoch);
    const forbidden = await bed.request(path, {
      method: 'PATCH',
      json: {
        provider: provider === 'telegram' ? 'discord' : 'telegram',
        allowed_sender_ids: ['42'],
      },
    });
    expect(forbidden.status).toBe(409);

    expect((await bed.request(`${path}/disconnect`, { method: 'POST' })).status).toBe(204);
    const disconnected = await bed.json<{ connections: Array<ChannelConnection> }>(
      '/api/ui/connections',
    );
    expect(disconnected.connections[0]).toMatchObject({
      state: 'disconnected',
      credentials_configured: true,
    });
    expect((await bed.request(`${path}/connect`, { method: 'POST' })).status).toBe(204);
    await bed.restart();

    const resumed = await bed.json<{ connections: Array<ChannelConnection> }>(
      '/api/ui/connections',
    );
    expect(resumed.connections).toHaveLength(1);
    expect(resumed.connections[0]).toMatchObject({
      id: saved.id,
      agent_id: saved.agent_id,
      state: 'connected',
      credentials_configured: true,
    });
    expect(JSON.stringify(resumed)).not.toContain(token);
    expect(JSON.stringify(resumed)).not.toContain('secret_ref');

    expect((await bed.request(path, { method: 'DELETE' })).status).toBe(204);

    const removed = await bed.json<{ connections: Array<ChannelConnection> }>(
      '/api/ui/connections',
    );
    expect(removed.connections[0]).toMatchObject({
      state: 'disconnected',
      credentials_configured: false,
    });
    expect(await bed.json('/api/ui/secrets')).toEqual({ configured: true, secrets: [] });
    expect((await bed.request(`${path}/connect`, { method: 'POST' })).status).toBe(422);
  },
);

test.concurrent.for(providers)(
  '%s rejects invalid allowlists and failed identity verification without opening a runtime',
  async (provider, { channelBed: bed, expect }) => {
    const path = '/api/ui/connections';
    const token = provider === 'telegram' ? telegramToken : discordToken;

    for (const allowed_sender_ids of [[], ['*'], [' ']]) {
      const invalid = await bed.request(path, {
        method: 'POST',
        json: { provider, bot_token: token, allowed_sender_ids },
      });
      expect(invalid.status).toBe(422);
    }
    expect(bed.provider.requests).toEqual([]);

    const rejected = await bed.request(path, {
      method: 'POST',
      json: { provider, bot_token: 'invalid-test-token', allowed_sender_ids: ['42'] },
    });

    expect(rejected.status).toBe(422);
    expect(JSON.stringify(await rejected.json())).not.toContain('invalid-test-token');
    expect(bed.provider.requests.map((request) => request.path)).toEqual([
      provider === 'telegram' ? '/getMe' : '/users/@me',
    ]);
    expect(bed.provider.discord.connections).toEqual([]);
    expect(bed.pi.records()).toEqual([]);
  },
);
