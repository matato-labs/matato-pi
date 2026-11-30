import type {
  Agent,
  BotGroup,
  Configuration,
  SessionRecord,
} from '../../../src/shared/apiTypes.ts';
import { createConversation, test } from '../../support/fixtures.ts';

test.concurrent('bot edits, categories, and main-bot settings survive restart and reach Pi', async ({
  bed,
  expect,
}) => {
  // Given a legacy avatar and conversation created through the public API.
  const { agent } = await bed.json<{ agent: Agent }>('/api/ui/agents', {
    method: 'POST',
    json: {
      name: 'Travel planner',
      role: '  Trip Advisor  ',
      instructions: 'Plan trips.',
      avatar_ref: '旅A2',
    },
  });
  const { session } = await bed.json<{ session: SessionRecord }>('/api/ui/sessions', {
    method: 'POST',
    json: { agent_id: agent.id },
  });
  expect(agent.avatar_ref).toBe('旅A2');
  expect(
    (
      await bed.request(`/api/ui/agents/${agent.id}`, {
        method: 'PATCH',
        json: { instructions: 'Keep the legacy avatar.' },
      })
    ).status,
  ).toBe(200);
  await bed.restart();
  expect((await bed.json<{ agents: Array<Agent> }>('/api/ui/agents')).agents).toEqual([
    expect.objectContaining({
      id: agent.id,
      role: 'Trip Advisor',
      avatar_ref: '旅A2',
      instructions: 'Keep the legacy avatar.',
    }),
  ]);

  // Given workspace defaults.
  const { group } = await bed.json<{ group: BotGroup }>('/api/ui/bot-groups', {
    method: 'POST',
    json: { name: '  Travel  ' },
  });
  expect(
    (
      await bed.request('/api/ui/settings', {
        method: 'PATCH',
        json: { model: 'mock/default', thinking_level: 'off' },
      })
    ).status,
  ).toBe(204);
  const edits = {
    name: '  Berlin guide  ',
    role: 'Local Guide',
    avatar_ref: 'image:9:teal',
    instructions: 'Use local transit.',
    model: '  mock/travel  ',
    thinking_level: 'high',
    bot_group_id: group.id,
    is_main: true,
  };

  // Placeholder selections remain valid before choosing the supplied artwork.
  const { agent: legacy } = await bed.json<{ agent: Agent }>(`/api/ui/agents/${agent.id}`, {
    method: 'PATCH',
    json: { avatar_ref: 'abstract:9:teal' },
  });
  expect(legacy.avatar_ref).toBe('abstract:9:teal');
  await bed.restart();
  expect((await bed.json<{ agents: Array<Agent> }>('/api/ui/agents')).agents).toEqual([
    expect.objectContaining({ id: agent.id, avatar_ref: 'abstract:9:teal' }),
  ]);

  const { agent: retired } = await bed.json<{ agent: Agent }>(`/api/ui/agents/${agent.id}`, {
    method: 'PATCH',
    json: { avatar_ref: 'image:12' },
  });
  expect(retired.avatar_ref).toBe('image:12');

  // When the owner edits the bot and restarts the backend.
  const { agent: edited } = await bed.json<{ agent: Agent }>(`/api/ui/agents/${agent.id}`, {
    method: 'PATCH',
    json: edits,
  });
  await bed.restart();
  const { agents } = await bed.json<{ agents: Array<Agent> }>('/api/ui/agents');
  const { groups } = await bed.json<{ groups: Array<BotGroup> }>('/api/ui/bot-groups');
  const opened = await bed.request(`/api/ui/sessions/${session.id}/open`, { method: 'POST' });

  // Then the normalized configuration persists and starts a real worker with the overrides.
  expect(edited).toMatchObject({ ...edits, name: 'Berlin guide', model: 'mock/travel' });
  expect(agents).toEqual([expect.objectContaining(edited)]);
  expect(groups).toEqual([{ id: group.id, name: 'Travel' }]);
  expect(opened.status).toBe(204);
  const start = bed.pi.records().find((record) => record.type === 'start');
  expect(start).toMatchObject({
    args: expect.arrayContaining([
      '--model',
      'mock/travel',
      '--thinking',
      'high',
      expect.stringContaining('Agent Berlin guide:\nUse local transit.'),
    ]),
  });

  // When optional overrides and organization are cleared, omitted instructions remain intact.
  const { agent: cleared } = await bed.json<{ agent: Agent }>(`/api/ui/agents/${agent.id}`, {
    method: 'PATCH',
    json: {
      role: ' ',
      avatar_ref: null,
      model: ' ',
      thinking_level: null,
      bot_group_id: null,
      is_main: false,
    },
  });
  await bed.restart();
  expect(
    (await bed.request(`/api/ui/sessions/${session.id}/open`, { method: 'POST' })).status,
  ).toBe(204);

  // Then new workers inherit defaults, without changing the canonical conversation.
  expect(cleared).toMatchObject({
    name: 'Berlin guide',
    instructions: edits.instructions,
    role: null,
    avatar_ref: null,
    model: null,
    thinking_level: null,
    bot_group_id: null,
    is_main: false,
  });
  expect((await bed.json<{ agents: Array<Agent> }>('/api/ui/agents')).agents).toEqual([
    expect.objectContaining(cleared),
  ]);
  expect(
    (await bed.json<{ configuration: Configuration }>('/api/ui/settings')).configuration,
  ).toMatchObject({ model: 'mock/default', thinking_level: 'off' });
  const starts = bed.pi.records().filter((record) => record.type === 'start');
  expect(starts.at(-1)).toMatchObject({
    args: expect.arrayContaining(['--model', 'mock/default', '--thinking', 'off']),
  });
  const { session: reused } = await bed.json<{ session: { id: string } }>('/api/ui/sessions', {
    method: 'POST',
    json: { agent_id: agent.id },
  });
  expect(reused.id).toBe(session.id);
});

test.concurrent('invalid bot and category changes leave the saved configuration unchanged', async ({
  bed,
  expect,
}) => {
  // Given a valid bot and category, without a running Pi worker.
  const { agent } = await createConversation(bed);
  const { group } = await bed.json<{ group: BotGroup }>('/api/ui/bot-groups', {
    method: 'POST',
    json: { name: 'Travel' },
  });
  const invalidEdits: Array<{ field: string; value: string | number }> = [
    { field: 'name', value: ' ' },
    { field: 'role', value: 'r'.repeat(81) },
    { field: 'name', value: '🧭'.repeat(121) },
    { field: 'avatar_ref', value: 'four' },
    { field: 'avatar_ref', value: '!' },
    { field: 'avatar_ref', value: 'image:13' },
    { field: 'avatar_ref', value: 'image:11:blue' },
    { field: 'avatar_ref', value: 'image:1:missing' },
    { field: 'avatar_ref', value: 'image:1:' },
    { field: 'avatar_ref', value: 'image:1:#ff0000' },
    { field: 'avatar_ref', value: 'image:0' },
    { field: 'avatar_ref', value: 'image:01' },
    { field: 'avatar_ref', value: 'image:../../secrets' },
    { field: 'avatar_ref', value: 'abstract:13:teal' },
    { field: 'avatar_ref', value: 'abstract:0:teal' },
    { field: 'avatar_ref', value: 'abstract:1:missing' },
    { field: 'avatar_ref', value: 'abstract:01:blue' },
    { field: 'instructions', value: 'é'.repeat(32_769) },
    { field: 'model', value: 'm'.repeat(241) },
    { field: 'thinking_level', value: 'turbo' },
    { field: 'bot_group_id', value: group.id + 1000 },
    { field: 'is_main', value: 'yes' },
  ];

  // When edits fail domain or HTTP schema validation.
  for (const { field, value } of invalidEdits) {
    const response = await bed.request(`/api/ui/agents/${agent.id}`, {
      method: 'PATCH',
      json: { [field]: value },
    });
    expect(response.status, field).toBe(422);
    expect(await response.json()).toMatchObject({
      errors: {
        [field]:
          field === 'avatar_ref' ? [expect.stringMatching(/valid avatar/i)] : expect.any(Array),
      },
    });
    if (field !== 'avatar_ref') continue;

    const rejectedCreate = await bed.request('/api/ui/agents', {
      method: 'POST',
      json: { name: 'Rejected avatar', avatar_ref: value },
    });
    expect(rejectedCreate.status, String(value)).toBe(422);
    expect(await rejectedCreate.json()).toMatchObject({
      errors: { avatar_ref: [expect.stringMatching(/valid avatar/i)] },
    });
  }
  for (const name of [' ', 'Main bots', 'Ungrouped', 'travel', 'g'.repeat(81)]) {
    const response = await bed.request('/api/ui/bot-groups', { method: 'POST', json: { name } });
    expect(response.status, name).toBe(422);
    expect(await response.json()).toMatchObject({ errors: { name: expect.any(Array) } });
  }
  const invalidCreate = await bed.request('/api/ui/agents', { method: 'POST', json: { name: '' } });
  const missingEdit = await bed.request(`/api/ui/agents/${agent.id + 1000}`, {
    method: 'PATCH',
    json: { name: 'Missing' },
  });
  await bed.restart();

  // Then rejected changes create no bot, category, runtime, or partial update.
  expect(invalidCreate.status).toBe(422);
  expect(missingEdit.status).toBe(404);
  expect((await bed.json<{ agents: Array<Agent> }>('/api/ui/agents')).agents).toEqual([
    expect.objectContaining(agent),
  ]);
  expect((await bed.json<{ groups: Array<BotGroup> }>('/api/ui/bot-groups')).groups).toEqual([
    group,
  ]);
  expect(bed.pi.records()).toEqual([]);
});
