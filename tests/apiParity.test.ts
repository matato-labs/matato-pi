import { expect, test, vi } from 'vitest';

import { apiFixture } from './apiFixture.js';

test('cold-start browser prompts fail visibly before consuming a durable draft', async () => {
  const { app, services, repository } = await apiFixture();
  const agent = services.agents.create({ name: 'Archived fixture' });
  const session = await services.sessions.createForAgent(agent.id, { start: false });

  services.agents.archive(agent.id);

  const response = await app.inject({
    method: 'POST',
    url: `/api/ui/sessions/${session.id}/command`,
    payload: { type: 'prompt', message: 'Keep this draft' },
  });

  expect(response.statusCode).toBe(422);
  expect(response.json()).toHaveProperty('error');
  expect(repository.turns(session.id)).toHaveLength(0);
});

test('session model options use Pi-supported thinking levels, including rejection', async () => {
  const { app, services } = await apiFixture();
  const session = await services.sessions.createForAgent(
    services.agents.create({ name: 'Models fixture' }).id,
  );
  const command = vi
    .spyOn(services.sessions, 'command')
    .mockResolvedValue({ type: 'response', success: true, data: { levels: ['off', 'low'] } });
  const response = await app.inject(`/api/ui/models?session_id=${session.id}`);

  expect(response.json()).toMatchObject({ thinking_levels: ['off', 'low'] });
  expect(command).toHaveBeenCalledWith(session.id, { type: 'get_available_thinking_levels' });

  command.mockResolvedValue({ type: 'response', success: false, error: 'Unsupported' });

  expect((await app.inject(`/api/ui/models?session_id=${session.id}`)).statusCode).toBe(422);
});

test.each(['telegram', 'discord'] as const)(
  'saves %s without a target and revokes credentials on deletion',
  async (provider) => {
    const { app, services } = await apiFixture();
    const response = await app.inject({
      method: 'POST',
      url: '/api/ui/connections',
      payload: {
        provider,
        bot_token: 'fixture-token',
        allowed_sender_ids: ['42'],
      },
    });

    expect(response.statusCode).toBe(201);

    const saved = response.json<{
      connection: { id: number; state: string; credentials_configured: boolean };
    }>().connection;

    expect(saved).toMatchObject({ state: 'connected', credentials_configured: true });
    expect(services.channels.status(saved.id)).toMatchObject({
      allowed_sender_ids: ['42'],
      allowed_destination_ids: [],
      config: {},
    });

    const updated = await app.inject({
      method: 'PATCH',
      url: `/api/ui/connections/${saved.id}`,
      payload: { provider, allowed_sender_ids: ['43'] },
    });

    expect(updated.statusCode).toBe(200);
    expect(services.channels.status(saved.id)?.allowed_sender_ids).toEqual(['43']);
    expect(
      (await app.inject({ method: 'DELETE', url: `/api/ui/connections/${saved.id}` })).statusCode,
    ).toBe(204);
    expect((await app.inject('/api/ui/connections')).json()).toMatchObject({
      connections: [{ id: saved.id, state: 'disconnected', credentials_configured: false }],
    });
    expect(services.settings.listSecrets()).toEqual([]);
  },
);
