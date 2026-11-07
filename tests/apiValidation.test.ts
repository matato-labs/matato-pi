import { expect, test } from 'vitest';

import { apiFixture } from './apiFixture.ts';

test('bot validation maps schema failures to legacy human-readable errors', async () => {
  const { app, services } = await apiFixture();
  const agent = services.agents.create({ name: 'Sender' });
  const session = await services.sessions.createForAgent(agent.id);
  const token = services.bridge.issue(
    session.id,
    agent.id,
    services.sessions.peerContext(session.id).generation,
  );
  const headers = { authorization: `Bearer ${token}`, 'x-matato-pi-session': session.id };
  const cases = [
    {
      payload: { bot_ids: 'not-an-array', message: 'Hello' },
      error: 'bot_ids must contain 1–4 targets',
    },
    { payload: { bot_ids: ['2'], message: 42 }, error: 'message must contain 1–4000 characters' },
    {
      payload: { bot_ids: ['2'], message: 'Hello', consult: 'true' },
      error: 'Invalid boolean option',
    },
  ];

  for (const item of cases) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/internal/bot-messages',
      headers,
      payload: item.payload,
    });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual({ error: item.error });
  }
});

test('channel action schema rejects forged routing while finite native actions stay disabled', async () => {
  const { app, services } = await apiFixture();
  const session = await services.sessions.createForAgent(
    services.agents.create({ name: 'Validation fixture' }).id,
  );
  const token = services.bridge.issue(
    session.id,
    session.agent_id,
    services.sessions.peerContext(session.id).generation,
  );
  const headers = { authorization: `Bearer ${token}`, 'x-matato-pi-session': session.id };
  const forged = await app.inject({
    method: 'POST',
    url: '/api/internal/channel-actions',
    headers,
    payload: { action: 'send', text: 'Hello', destination: 'forged' },
  });

  expect(forged.json()).toEqual({ error: 'unsupported_action_or_options' });

  const native = await app.inject({
    method: 'POST',
    url: '/api/internal/channel-actions',
    headers,
    payload: { action: 'fetch_messages', limit: 2, before: '500' },
  });

  expect(native.json()).toEqual({ error: 'unsupported_action' });

  const unbound = await app.inject({
    method: 'POST',
    url: '/api/internal/channel-actions',
    headers,
    payload: { action: 'send', text: 'Hello' },
  });

  expect(unbound.json()).toEqual({ error: 'forbidden_or_stale' });
  expect((await app.inject({ url: '/api/internal/channel-status', headers })).json()).toEqual({
    error: 'unbound_session',
  });
  expect((await app.inject({ url: '/api/internal/channel-status?id=1', headers })).json()).toEqual({
    error: 'delivery_not_found',
  });
});
