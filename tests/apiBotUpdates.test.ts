import { expect, test, vi } from 'vitest';

import { apiFixture } from './apiFixture.js';

async function fixture() {
  const { app, services } = await apiFixture();
  const caller = services.agents.create({ name: 'Caller', instructions: 'Original instructions' });
  const other = services.agents.create({ name: 'Other', model: 'provider/model' });
  const session = await services.sessions.createForAgent(caller.id);
  const context = services.sessions.peerContext(session.id);
  const token = services.bridge.issue(session.id, caller.id, context.generation);
  const headers = { authorization: `Bearer ${token}`, 'x-matato-pi-session': session.id };

  return { app, services, caller, other, session, context, headers };
}

test('bots update themselves and other bots without replacing omitted attributes', async () => {
  const { app, services, caller, other, headers } = await fixture();
  const self = await app.inject({
    method: 'PATCH',
    url: '/api/internal/agents/self',
    headers,
    payload: { name: 'Renamed caller' },
  });

  expect(self.statusCode).toBe(200);
  expect(services.agents.get(caller.id)).toMatchObject({
    name: 'Renamed caller',
    instructions: 'Original instructions',
  });

  const instructions = 'é'.repeat(32_768);
  const response = await app.inject({
    method: 'PATCH',
    url: `/api/internal/agents/${other.id}`,
    headers,
    payload: { instructions, avatar_ref: 'RV', model: null, thinking_level: 'high' },
  });

  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({
    agent: {
      id: other.id,
      name: 'Other',
      model: null,
      thinking_level: 'high',
      bot_group_id: null,
      is_main: false,
    },
  });
  expect(Buffer.byteLength(response.body)).toBeLessThan(16_000);
  expect(services.agents.get(other.id)).toMatchObject({
    name: 'Other',
    instructions,
    avatar_ref: 'RV',
    model: null,
    thinking_level: 'high',
  });

  const clear = await app.inject({
    method: 'PATCH',
    url: `/api/internal/agents/${other.id}`,
    headers,
    payload: { instructions: '', thinking_level: null },
  });

  expect(clear.statusCode).toBe(200);
  expect(services.agents.get(other.id)).toMatchObject({ instructions: '', thinking_level: null });
});

test('bot updates reject invalid attributes, IDs, and archived targets without saving', async () => {
  const { app, services, other, headers } = await fixture();
  const before = services.agents.get(other.id);

  for (const payload of [
    { name: ' ' },
    { name: 'x'.repeat(121) },
    { instructions: 'é'.repeat(32_769) },
    { thinking_level: 'invalid' },
    { avatar_ref: 'too long' },
    { parent_id: 1 },
  ]) {
    const response = await app.inject({
      method: 'PATCH',
      url: `/api/internal/agents/${other.id}`,
      headers,
      payload,
    });

    expect(response.statusCode).toBe(422);
    expect(services.agents.get(other.id)).toEqual(before);
  }

  for (const id of ['missing', '0', '9007199254740992', '999999']) {
    const response = await app.inject({
      method: 'PATCH',
      url: `/api/internal/agents/${id}`,
      headers,
      payload: { name: 'Rejected' },
    });

    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    expect(services.agents.get(other.id)).toEqual(before);
  }

  services.agents.archive(other.id);
  const response = await app.inject({
    method: 'PATCH',
    url: `/api/internal/agents/${other.id}`,
    headers,
    payload: { name: 'Rejected' },
  });

  expect(response.statusCode).toBeGreaterThanOrEqual(400);
  expect(services.agents.get(other.id)?.name).toBe('Other');
});

test('bot updates require a current session-bound bridge credential', async () => {
  const { app, services, other, session, context, headers } = await fixture();
  const before = services.agents.get(other.id);
  const update = (auth = headers) =>
    app.inject({
      method: 'PATCH',
      url: `/api/internal/agents/${other.id}`,
      headers: auth,
      payload: { name: 'Rejected' },
    });

  expect((await update({ ...headers, authorization: '' })).statusCode).toBe(401);
  expect((await update({ ...headers, 'x-matato-pi-session': 'forged' })).statusCode).toBe(403);
  expect(
    (
      await update({
        ...headers,
        authorization: `Bearer ${services.bridge.issue('', null, 'standalone')}`,
      })
    ).statusCode,
  ).toBe(403);

  vi.spyOn(services.sessions, 'peerContext').mockReturnValue({ ...context, generation: 'stale' });
  expect((await update()).statusCode).toBe(403);
  services.bridge.revoke(session.id);
  expect((await update()).statusCode).toBe(401);
  expect(services.agents.get(other.id)).toEqual(before);
});
