import { request as httpRequest } from 'node:http';

import { expect, onTestFinished, test, vi } from 'vitest';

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
      name: 'Another independent bot',
      model: null,
      thinking_level: null,
      bot_group_id: null,
      is_main: false,
    },
  });
});

test.each([
  ['revoked', 401],
  ['stale', 403],
  ['stopped', 403],
] as const)(
  'bot creation rejects a %s source during body upload without saving',
  async (state, status) => {
    const { app, services } = await apiFixture();
    const creator = services.agents.create({ name: 'Creator' });
    const session = await services.sessions.createForAgent(creator.id);
    const context = services.sessions.peerContext(session.id);
    const token = services.bridge.issue(session.id, creator.id, context.generation);
    const peerContext = vi.spyOn(services.sessions, 'peerContext');
    const create = vi.spyOn(services.agents, 'create');
    const sessionsBefore = services.sessions.list();

    await app.listen({ port: 0, host: '127.0.0.1' });

    const address = app.server.address();

    if (!address || typeof address === 'string') throw new Error('Expected a TCP address');

    const body = JSON.stringify({ name: 'Must not be saved' });
    const request = httpRequest({
      host: '127.0.0.1',
      port: address.port,
      path: '/api/internal/agents',
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'x-matato-pi-session': session.id,
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
      },
    });
    const response = new Promise<{ statusCode: number | undefined; body: string }>(
      (resolve, reject) => {
        request.on('error', reject);
        request.on('response', (reply) => {
          const chunks: Array<string> = [];

          reply.setEncoding('utf8');
          reply.on('data', (chunk: string) => chunks.push(chunk));
          reply.on('error', reject);
          reply.on('end', () => resolve({ statusCode: reply.statusCode, body: chunks.join('') }));
        });
      },
    );

    onTestFinished(() => {
      request.destroy();
    });
    request.write(body.slice(0, 10));
    // Wait for source validation, while the incomplete body prevents the handler from running.
    await vi.waitFor(() => expect(peerContext).toHaveBeenCalledOnce());
    expect(peerContext.mock.results[0]?.type).toBe('return');
    expect(create).not.toHaveBeenCalled();

    if (state === 'revoked') services.bridge.revoke(session.id);
    else if (state === 'stale') services.bridge.updateGeneration(session.id, 'stale');
    else await services.sessions.stop(session.id);

    request.end(body.slice(10));

    const result = await response;

    expect(result.statusCode).toBe(status);
    expect(JSON.parse(result.body)).toEqual({
      error:
        state === 'revoked' ? 'unauthorized' : 'Source session does not match bridge credential',
    });
    expect(create).not.toHaveBeenCalled();
    expect(services.agents.list().map((agent) => agent.name)).toEqual(['Creator']);
    expect(services.sessions.list().map((entry) => entry.id)).toEqual(
      sessionsBefore.map((entry) => entry.id),
    );
  },
);

test('bot creation returns a compact summary and saves maximum-size instructions unchanged', async () => {
  const { app, services } = await apiFixture();
  const creator = services.agents.create({ name: 'Creator' });
  const session = await services.sessions.createForAgent(creator.id);
  const context = services.sessions.peerContext(session.id);
  const token = services.bridge.issue(session.id, creator.id, context.generation);
  const group = services.agents.createGroup('Reviewers');
  const instructions = 'é'.repeat(32_768);
  const response = await app.inject({
    method: 'POST',
    url: '/api/internal/agents',
    headers: { authorization: `Bearer ${token}`, 'x-matato-pi-session': session.id },
    payload: {
      name: 'Independent reviewer',
      instructions,
      model: 'provider/model',
      thinking_level: 'high',
      bot_group_id: group.id,
      is_main: true,
    },
  });

  expect(response.statusCode).toBe(201);
  expect(Buffer.byteLength(response.body)).toBeLessThan(16_000);

  const { agent } = response.json<{ agent: { id: number } }>();

  expect(response.json()).toEqual({
    agent: {
      id: agent.id,
      name: 'Independent reviewer',
      model: 'provider/model',
      thinking_level: 'high',
      bot_group_id: group.id,
      is_main: true,
    },
  });
  expect(services.agents.get(agent.id)?.instructions).toBe(instructions);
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
