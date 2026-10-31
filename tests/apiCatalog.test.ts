import { expect, test, vi } from 'vitest';

import { apiFixture } from './apiFixture.js';

test('automation methods retain the legacy envelope, ownership and persistent history', async () => {
  const { app, services } = await apiFixture();
  const agent = services.agents.create({ name: 'Scheduler' });
  const payload = {
    agent_id: agent.id,
    job_name: 'review',
    schedule: '0 9 * * *',
    user_prompt: 'Review',
    model: 'ignored',
    use_skill: true,
  };
  const created = await app.inject({ method: 'POST', url: '/api/automations', payload });

  expect(created.statusCode).toBe(201);

  const { automation } = created.json<{ automation: { id: number; session_id: string } }>();

  expect(Object.keys(created.json().automation).sort()).toEqual([
    'agent_id',
    'can_overlap',
    'enabled',
    'id',
    'job_name',
    'schedule',
    'session_id',
    'user_prompt',
  ]);
  expect((await app.inject('/api/automations')).json()).toEqual({
    automations: [created.json().automation],
  });
  expect((await app.inject(`/api/automations/${automation.id}`)).json()).toEqual(created.json());

  const updated = await app.inject({
    method: 'PUT',
    url: `/api/automations/${automation.id}`,
    payload: { enabled: false, session_id: 'forged' },
  });

  expect(updated.json().automation).toMatchObject({
    enabled: false,
    session_id: automation.session_id,
  });

  const patched = await app.inject({
    method: 'PATCH',
    url: `/api/automations/${automation.id}`,
    payload: { user_prompt: 'Updated' },
  });

  expect(patched.json().automation.user_prompt).toBe('Updated');

  const blocked = await app.inject({
    method: 'DELETE',
    url: `/api/ui/sessions/${automation.session_id}`,
  });

  expect(blocked.statusCode).toBe(409);
  expect(
    (await app.inject({ method: 'DELETE', url: `/api/automations/${automation.id}` })).statusCode,
  ).toBe(204);
  expect(services.sessions.get(automation.session_id)).not.toBeNull();
  expect((await app.inject(`/api/automations/${automation.id}`)).json()).toEqual({
    error: 'Automation not found',
  });
});

test('automation invalid fields preserve changeset errors and invalid IDs return 404', async () => {
  const { app } = await apiFixture();
  const result = await app.inject({
    method: 'POST',
    url: '/api/automations',
    payload: { job_name: 'missing', schedule: 'invalid', user_prompt: 'Review' },
  });

  expect(result.statusCode).toBe(422);
  expect(result.json()).toMatchObject({
    errors: { agent_id: ["can't be blank"], schedule: ['is invalid'] },
  });

  const invalid = await app.inject('/api/automations/NaN');

  expect(invalid.statusCode).toBe(404);
  expect(invalid.json()).toEqual({ error: 'Automation not found' });
});

test('agent and settings UI routes persist data but never expose encrypted secrets', async () => {
  const { app, services } = await apiFixture();
  const created = await app.inject({
    method: 'POST',
    url: '/api/ui/agents',
    payload: { name: 'Helper', instructions: 'Help' },
  });

  expect(created.statusCode).toBe(201);

  const id = created.json<{ agent: { id: number } }>().agent.id;

  expect(
    (
      await app.inject({
        method: 'PATCH',
        url: `/api/ui/agents/${id}`,
        payload: { name: 'Renamed' },
      })
    ).json().agent.name,
  ).toBe('Renamed');
  expect(
    (await app.inject({ method: 'POST', url: `/api/ui/agents/${id}/archive` })).statusCode,
  ).toBe(204);
  expect((await app.inject('/api/ui/agents')).json()).toEqual({ agents: [] });
  expect((await app.inject('/api/ui/agents?include_archived=true')).json().agents).toHaveLength(1);
  expect(
    (
      await app.inject({
        method: 'PATCH',
        url: '/api/ui/settings',
        payload: { model: 'provider/model', thinking_level: 'high' },
      })
    ).statusCode,
  ).toBe(204);
  expect((await app.inject('/api/ui/settings')).json()).toEqual({
    configuration: { model: 'provider/model', thinking_level: 'high', timezone: 'Europe/Berlin' },
    secrets_configured: true,
  });
  expect(
    (
      await app.inject({
        method: 'PUT',
        url: '/api/ui/secrets/provider.key',
        payload: { value: 'PRIVATE' },
      })
    ).statusCode,
  ).toBe(204);
  expect(services.settings.fetchSecret('provider.key')).toBe('PRIVATE');

  const secrets = await app.inject('/api/ui/secrets');

  expect(secrets.json().secrets[0].key).toBe('provider.key');
  expect(secrets.body).not.toContain('PRIVATE');
  expect(
    (await app.inject({ method: 'DELETE', url: '/api/ui/secrets/provider.key' })).statusCode,
  ).toBe(204);
  expect((await app.inject('/api/ui/diagnostics')).json()).toMatchObject({
    status: 'ok',
    workers: [],
    logs: [],
  });
});

test('timezone API validates input and persists the saved setting', async () => {
  const { app } = await apiFixture();

  for (const timezone of ['Invalid/Timezone', '', null, { nested: 'UTC' }]) {
    const response = await app.inject({
      method: 'PATCH',
      url: '/api/ui/settings',
      payload: { timezone },
    });

    expect(response.statusCode).toBe(422);
    expect(response.json().errors.timezone).toBeTruthy();
  }

  expect(
    (await app.inject({ method: 'PATCH', url: '/api/ui/settings', payload: { timezone: 'UTC' } }))
      .statusCode,
  ).toBe(204);
  expect((await app.inject('/api/ui/settings')).json().configuration.timezone).toBe('UTC');
});

test('trust boundary rejects wrong shapes and internal errors do not leak', async () => {
  const { app, services } = await apiFixture();
  const invalid = await app.inject({
    method: 'POST',
    url: '/api/ui/agents',
    payload: { name: { nested: 'name' } },
  });

  expect(invalid.statusCode).toBe(422);
  expect(invalid.json()).toEqual({ errors: { name: ['is invalid'] } });

  vi.spyOn(services.agents, 'list').mockImplementation(() => {
    throw new Error('SQL private.token failed');
  });

  expect((await app.inject('/api/ui/agents')).json()).toEqual({ error: 'Operation failed' });
  expect(
    (
      await app.inject({
        method: 'POST',
        url: '/api/ui/agents',
        headers: { 'content-type': 'application/json' },
        payload: '{',
      })
    ).json(),
  ).toEqual({ error: 'Invalid JSON' });
});
