import { expect, test, vi } from 'vitest';

import { apiFixture } from './apiFixture.js';

test('internal tools require live bridge ownership, exact source and generation', async () => {
  const { app, services } = await apiFixture();
  const agent = services.agents.create({ name: 'Source' });

  services.agents.create({ name: 'Target' });

  const session = await services.sessions.createForAgent(agent.id);
  const context = services.sessions.peerContext(session.id);
  const token = services.bridge.issue(session.id, agent.id, context.generation);
  const headers = { authorization: `Bearer ${token}`, 'x-matato-pi-session': session.id };

  expect((await app.inject('/api/internal/agents')).statusCode).toBe(401);
  expect(
    (
      await app.inject({
        url: '/api/internal/agents',
        headers: { ...headers, 'x-matato-pi-session': 'forged' },
      })
    ).statusCode,
  ).toBe(403);

  const bots = await app.inject({ url: '/api/internal/agents', headers });

  expect(bots.statusCode).toBe(200);
  expect(bots.json()).toMatchObject({ bots: [{ name: 'Target' }] });
  expect((await app.inject({ url: '/api/internal/threads', headers })).statusCode).toBe(200);

  const source = vi.spyOn(services.botMessages, 'sendMessage');
  const forged = await app.inject({
    method: 'POST',
    url: '/api/internal/bot-messages',
    headers,
    payload: { bot_ids: ['2'], message: 'No admission', sender_id: 'forged' },
  });

  expect(forged.statusCode).toBe(422);
  expect(source).not.toHaveBeenCalled();

  vi.spyOn(services.sessions, 'peerContext').mockReturnValue({ ...context, generation: 'newTurn' });

  expect((await app.inject({ url: '/api/internal/agents', headers })).statusCode).toBe(403);
  expect((await app.inject({ url: '/api/internal/channel-status', headers })).json()).toEqual({
    error: 'invalid_session_context',
  });

  services.bridge.revoke(session.id);

  expect((await app.inject({ url: '/api/internal/threads', headers })).statusCode).toBe(401);
});

test('message endpoints enforce bridge caller receipts, strict shapes and legacy errors', async () => {
  const { app, services } = await apiFixture();
  const connection = await services.channels.saveIntegration('discord', 'secret', ['sender'], '99');

  await services.channels.receiveEvent(connection.id, connection.epoch, {
    event_key: 'source',
    kind: 'message',
    actor_key: 'sender',
    channel_key: '99',
    text: 'Hello',
  });
  const token = services.bridge.issue('', null, 'standalone');
  const headers = { authorization: `Bearer ${token}` };
  const destinations = await app.inject({ url: '/api/internal/message-destinations', headers });

  expect(destinations.statusCode).toBe(200);
  expect(destinations.json()).toMatchObject({
    destinations: [{ connection_id: connection.id, channel_key: '99' }],
  });
  expect(destinations.body).not.toContain('secret');

  const payload = {
    destination: { connection_id: connection.id, channel_key: '99' },
    text: 'Hello',
    request_key: 'once',
  };
  const sent = await app.inject({
    method: 'POST',
    url: '/api/internal/message-send',
    headers,
    payload,
  });

  expect(sent.statusCode).toBe(200);

  const receipt = sent.json<{ id: number; state: string }>();

  expect(Object.keys(receipt).sort()).toEqual(['id', 'state']);
  expect(
    (
      await app.inject({ method: 'POST', url: '/api/internal/message-send', headers, payload })
    ).json(),
  ).toEqual(receipt);

  const conflict = await app.inject({
    method: 'POST',
    url: '/api/internal/message-send',
    headers,
    payload: { ...payload, text: 'Different' },
  });

  expect(conflict.statusCode).toBe(409);
  expect(conflict.json()).toEqual({ error: 'idempotency_conflict' });
  expect(
    (await app.inject({ url: `/api/internal/message-status?id=${receipt.id}`, headers })).json(),
  ).toEqual(receipt);

  const invalid = await app.inject({
    method: 'POST',
    url: '/api/internal/message-send',
    headers,
    payload: {
      ...payload,
      destination: { connection_id: String(connection.id), channel_key: '99' },
    },
  });

  expect(invalid.json()).toEqual({ error: 'invalid_message' });
  expect(
    (
      await app.inject({
        method: 'POST',
        url: '/api/internal/message-send',
        headers,
        payload: { ...payload, text: 'é'.repeat(8001) },
      })
    ).json(),
  ).toEqual({ error: 'invalid_message' });
  expect(
    (await app.inject({ url: '/api/internal/message-status?id=invalid', headers })).json(),
  ).toEqual({
    error: 'delivery_not_found',
  });
  expect(
    (await app.inject({ url: '/api/internal/message-destinations?forged=true', headers })).json(),
  ).toEqual({
    error: 'unsupported_destination_options',
  });

  const foreign = { authorization: `Bearer ${services.bridge.issue('', null, 'other')}` };

  expect(
    (await app.inject({ url: `/api/internal/message-status?id=${receipt.id}`, headers: foreign }))
      .statusCode,
  ).toBe(422);
});

test('UI connections expose safe fields and deletion revokes credentials and authority', async () => {
  const { app, services } = await apiFixture();
  const response = await app.inject({
    method: 'POST',
    url: '/api/ui/connections',
    payload: {
      provider: 'discord',
      bot_token: 'PRIVATE',
      allowed_sender_ids: ['sender'],
      target_channel_id: '99',
    },
  });

  expect(response.statusCode).toBe(201);

  const id = response.json<{ connection: { id: number } }>().connection.id;

  expect(response.body).not.toContain('PRIVATE');
  expect(response.body).not.toContain('secret_ref');
  expect(response.body).not.toContain('fingerprint');
  expect((await app.inject('/api/ui/connections')).json()).toMatchObject({
    connections: [{ id, state: 'connected' }],
  });
  expect(
    (await app.inject({ method: 'DELETE', url: `/api/ui/connections/${id}` })).statusCode,
  ).toBe(204);
  expect(services.channels.status(id)).toMatchObject({ enabled: false, state: 'disconnected' });
  expect(services.settings.listSecrets()).toEqual([]);
  expect(
    (await app.inject({ method: 'POST', url: `/api/ui/connections/${id}/connect` })).statusCode,
  ).toBe(422);
});
