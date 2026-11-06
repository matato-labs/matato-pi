import { expect, test, vi } from 'vitest';

import { apiFixture } from './apiFixture.js';

test('bots create persistent independent bots that are discoverable and can create bots', async () => {
  const { app, services } = await apiFixture();
  const creator = services.agents.create({ name: 'Creator', instructions: 'Private instructions' });
  const session = await services.sessions.createForAgent(creator.id);
  const context = services.sessions.peerContext(session.id);
  const token = services.bridge.issue(session.id, creator.id, context.generation);
  const headers = { authorization: `Bearer ${token}`, 'x-matato-pi-session': session.id };
  const response = await app.inject({
    method: 'POST',
    url: '/api/internal/agents',
    headers,
    payload: {
      name: 'Independent',
      instructions: 'Review code',
      model: 'provider/model',
      thinking_level: 'high',
    },
  });

  expect(response.statusCode).toBe(201);

  const { agent } = response.json<{ agent: { id: number } }>();

  expect(services.agents.get(agent.id)).toMatchObject({
    name: 'Independent',
    instructions: 'Review code',
    model: 'provider/model',
    thinking_level: 'high',
    bot_group_id: null,
    is_main: false,
  });
  expect((await app.inject({ url: '/api/internal/agents', headers })).json()).toMatchObject({
    bots: expect.arrayContaining([expect.objectContaining({ name: 'Independent' })]),
  });

  const newSession = await services.sessions.createForAgent(agent.id);
  const newContext = services.sessions.peerContext(newSession.id);
  const newToken = services.bridge.issue(newSession.id, agent.id, newContext.generation);
  const next = await app.inject({
    method: 'POST',
    url: '/api/internal/agents',
    headers: { authorization: `Bearer ${newToken}`, 'x-matato-pi-session': newSession.id },
    payload: { name: 'Another independent bot' },
  });

  expect(next.statusCode).toBe(201);
  expect(next.json()).toMatchObject({
    agent: {
      instructions: '',
      model: null,
      thinking_level: null,
      bot_group_id: null,
      is_main: false,
    },
  });
});

test('bot creation rejects invalid settings and missing, forged, stale or revoked credentials', async () => {
  const { app, services } = await apiFixture();
  const creator = services.agents.create({ name: 'Creator' });
  const session = await services.sessions.createForAgent(creator.id);
  const context = services.sessions.peerContext(session.id);
  const token = services.bridge.issue(session.id, creator.id, context.generation);
  const headers = { authorization: `Bearer ${token}`, 'x-matato-pi-session': session.id };
  const create = (auth = headers, payload = { name: 'Rejected' }) =>
    app.inject({ method: 'POST', url: '/api/internal/agents', headers: auth, payload });

  expect((await create({ authorization: '', 'x-matato-pi-session': session.id })).statusCode).toBe(
    401,
  );
  expect((await create({ ...headers, 'x-matato-pi-session': 'forged' })).statusCode).toBe(403);
  expect(
    (
      await create({
        ...headers,
        authorization: `Bearer ${services.bridge.issue('', null, 'standalone')}`,
      })
    ).statusCode,
  ).toBe(403);

  for (const payload of [
    {},
    { name: ' ' },
    { name: 'x'.repeat(121) },
    { name: 'Bad', thinking_level: 'invalid' },
    { name: 'Bad', instructions: 'x'.repeat(65_537) },
    { name: 'Bad', parent_id: creator.id },
  ]) {
    expect(
      (await app.inject({ method: 'POST', url: '/api/internal/agents', headers, payload }))
        .statusCode,
    ).toBe(422);
  }

  vi.spyOn(services.sessions, 'peerContext').mockReturnValue({ ...context, generation: 'stale' });
  expect((await create()).statusCode).toBe(403);
  services.bridge.revoke(session.id);
  expect((await create()).statusCode).toBe(401);
  expect(services.agents.list().map((agent) => agent.name)).toEqual(['Creator']);
});
