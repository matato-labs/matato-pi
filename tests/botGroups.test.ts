import { expect, test } from 'vitest';

import { createAgentsService } from '../src/domain/agents/index.ts';
import { ValidationError } from '../src/domain/settings/index.ts';
import { createAgentsRepository } from '../src/storage/agentsRepository.ts';
import { openDatabase } from '../src/storage/database.ts';
import { apiFixture } from './apiFixture.ts';
import { storageFixture } from './storageFixtures.ts';

test('groups and independent main status persist while profile edits preserve assignment', () => {
  const fixture = storageFixture();
  const group = fixture.agents.createGroup('  Research  ');
  const agent = fixture.agents.create({ name: 'Helper' });

  expect(group.name).toBe('Research');
  expect(agent).toMatchObject({ bot_group_id: null, is_main: false });
  expect(fixture.agents.update(agent.id, { bot_group_id: group.id, is_main: true })).toMatchObject({
    bot_group_id: group.id,
    is_main: true,
  });
  fixture.agents.update(agent.id, {
    name: 'Renamed',
    instructions: 'Updated',
    model: 'provider/model',
  });

  const reopened = openDatabase(fixture.path);

  try {
    const service = createAgentsService({ repository: createAgentsRepository(reopened) });

    expect(service.listGroups()).toEqual([group]);
    expect(service.get(agent.id)).toMatchObject({
      name: 'Renamed',
      instructions: 'Updated',
      model: 'provider/model',
      bot_group_id: group.id,
      is_main: true,
    });
    expect(service.update(agent.id, { bot_group_id: null })).toMatchObject({
      bot_group_id: null,
      is_main: true,
    });
    expect(service.update(agent.id, { is_main: false })).toMatchObject({
      bot_group_id: null,
      is_main: false,
    });
  } finally {
    reopened.close();
  }
});

test('group validation rejects reserved labels, invalid names and case-insensitive duplicates', () => {
  const { agents } = storageFixture();

  for (const name of ['', '  ', 'x'.repeat(81), ' Main Bots ', 'UNGROUPED']) {
    expect(() => agents.createGroup(name)).toThrow(ValidationError);
  }

  const group = agents.createGroup('Équipe');

  expect(() => agents.createGroup(' équipe ')).toThrow(ValidationError);
  expect(agents.listGroups()).toEqual([group]);
  expect(agents.createGroup('x'.repeat(80)).name).toHaveLength(80);
});

test('groups API creates and lists groups, rejects malformed and duplicate names', async () => {
  const { app } = await apiFixture();

  expect((await app.inject('/api/ui/bot-groups')).json()).toEqual({ groups: [] });

  const created = await app.inject({
    method: 'POST',
    url: '/api/ui/bot-groups',
    payload: { name: '  Work  ' },
  });
  const group = created.json<{ group: { id: number; name: string } }>().group;

  expect(created.statusCode).toBe(201);
  expect(group).toEqual({ id: expect.any(Number), name: 'Work' });
  expect((await app.inject('/api/ui/bot-groups')).json()).toEqual({ groups: [group] });

  for (const payload of [
    {},
    { name: null },
    { name: 1 },
    { name: {} },
    { name: '' },
    { name: 'x'.repeat(81) },
    { name: 'Main Bots' },
    { name: ' ungrouped ' },
    { name: 'wOrK' },
  ]) {
    const response = await app.inject({ method: 'POST', url: '/api/ui/bot-groups', payload });

    expect(response.statusCode).toBe(422);
    expect(response.json().errors.name).toBeTruthy();
  }
  expect((await app.inject('/api/ui/bot-groups')).json()).toEqual({ groups: [group] });
});

test('agent API validates assignment types and existence without changing saved metadata', async () => {
  const { app, services } = await apiFixture();
  const group = services.agents.createGroup('Work');
  const agent = services.agents.create({ name: 'Helper' });
  const url = `/api/ui/agents/${agent.id}`;

  for (const bot_group_id of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, 999, '1', false, {}]) {
    const response = await app.inject({ method: 'PATCH', url, payload: { bot_group_id } });

    expect(response.statusCode).toBe(422);
    expect(response.json().errors.bot_group_id).toBeTruthy();
  }
  for (const is_main of [null, 'true', 1, {}]) {
    const response = await app.inject({ method: 'PATCH', url, payload: { is_main } });

    expect(response.statusCode).toBe(422);
    expect(response.json().errors.is_main).toBeTruthy();
  }
  expect(services.agents.get(agent.id)).toEqual(agent);

  const assigned = await app.inject({
    method: 'PATCH',
    url,
    payload: { bot_group_id: group.id, is_main: true },
  });

  expect(assigned.statusCode).toBe(200);
  expect(assigned.json().agent).toMatchObject({ bot_group_id: group.id, is_main: true });

  const edited = await app.inject({
    method: 'PATCH',
    url,
    payload: { instructions: 'New profile' },
  });

  expect(edited.json().agent).toMatchObject({ bot_group_id: group.id, is_main: true });
  expect((await app.inject('/api/ui/agents')).json().agents[0]).toMatchObject({
    bot_group_id: group.id,
    is_main: true,
  });
  expect(
    (
      await app.inject({ method: 'PATCH', url, payload: { bot_group_id: null, is_main: false } })
    ).json().agent,
  ).toMatchObject({ bot_group_id: null, is_main: false });
});
