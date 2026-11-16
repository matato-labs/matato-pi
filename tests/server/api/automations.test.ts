import type { JsonObject } from '../../../src/domain/sessions/types.ts';
import type { Automation, SessionPage } from '../../support/automations/fixtures.ts';
import { automationInput, createAutomation } from '../../support/automations/fixtures.ts';
import { snapshot } from '../../support/bots/fixtures.ts';
import { createConversation, test } from '../../support/fixtures.ts';

test.concurrent(
  'automation CRUD normalizes form values and preserves canonical session ownership',
  { timeout: 30_000 },
  async ({ bed, expect }) => {
    // Given two standing conversations and a disabled job submitted as form values.
    const owner = await createConversation(bed);
    const other = await createConversation(bed, { name: 'Other bot' });
    const response = await bed.request('/api/automations', {
      method: 'POST',
      json: {
        ...automationInput(owner.agent.id),
        agent_id: String(owner.agent.id),
        enabled: '0',
        can_overlap: '1',
        session_id: other.session.id,
        ignored: 'Not a persisted field',
      },
    });
    expect(response.status).toBe(201);
    const { automation } = (await response.json()) as { automation: Automation };
    expect(automation).toEqual({
      ...automationInput(owner.agent.id),
      id: expect.any(Number),
      session_id: owner.session.id,
      enabled: false,
      can_overlap: true,
    });
    const path = `/api/automations/${automation.id}`;
    expect(await bed.json(path)).toEqual({ automation });
    expect(await bed.json('/api/automations')).toEqual({ automations: [automation] });

    // When partial PATCH and PUT edits try to spoof session ownership, then the backend restarts.
    const { automation: renamed } = await bed.json<{ automation: Automation }>(path, {
      method: 'PATCH',
      json: { job_name: 'Updated reminder', session_id: other.session.id },
    });
    expect(renamed).toEqual({ ...automation, job_name: 'Updated reminder' });
    const { automation: edited } = await bed.json<{ automation: Automation }>(path, {
      method: 'PUT',
      json: { schedule: '0 9 * * 1-5', enabled: 'false', can_overlap: 'false' },
    });
    expect(edited).toEqual({ ...renamed, schedule: '0 9 * * 1-5', can_overlap: false });
    await bed.restart();

    // Then normalized edits persist without starting Pi, and deletion retains both conversations.
    expect(await bed.json(path)).toEqual({ automation: edited });
    expect(await bed.json('/api/automations')).toEqual({ automations: [edited] });
    expect((await bed.request(path, { method: 'DELETE' })).status).toBe(204);
    expect(await bed.json('/api/automations')).toEqual({ automations: [] });
    expect((await bed.request(path)).status).toBe(404);
    expect((await bed.request(path, { method: 'PATCH', json: { enabled: true } })).status).toBe(
      404,
    );
    expect((await bed.request(path, { method: 'DELETE' })).status).toBe(404);
    expect((await snapshot(bed, owner.session.id)).view.messages).toEqual([]);
    expect((await snapshot(bed, other.session.id)).view.messages).toEqual([]);
    expect(bed.pi.records()).toEqual([]);
  },
);

test('deleting an automation retains its completed conversation after restart', async ({
  bed,
  expect,
}) => {
  bed.pi.configure({ turns: [{ text: 'Your travel brief is ready.' }] });
  const { agent, session } = await createConversation(bed);
  const automation = await createAutomation(bed, agent.id, { enabled: false });
  const response = await bed.request(`/api/ui/sessions/${session.id}/command`, {
    method: 'POST',
    json: { type: 'prompt', message: 'Prepare my travel brief.' },
  });
  expect(response.status).toBe(204);
  await expect.poll(async () => (await snapshot(bed, session.id)).view.status).toBe('settled');
  const { messages } = (await snapshot(bed, session.id)).view;
  expect(messages).toHaveLength(2);
  expect(messages[1]).toMatchObject({
    role: 'assistant',
    content: [{ type: 'text', text: 'Your travel brief is ready.' }],
  });

  expect(
    (await bed.request(`/api/automations/${automation.id}`, { method: 'DELETE' })).status,
  ).toBe(204);
  await bed.restart();

  expect(await bed.json('/api/automations')).toEqual({ automations: [] });
  expect((await snapshot(bed, session.id)).view.messages).toEqual(messages);
});

test.concurrent(
  'rejected automation input and ownership changes leave jobs and conversations unchanged',
  { timeout: 30_000 },
  async ({ bed, expect }) => {
    // Given one saved job whose owning bot and standing session cannot change.
    const owner = await createConversation(bed);
    const other = await createConversation(bed, { name: 'Other bot' });
    const automation = await createAutomation(bed, owner.agent.id, { enabled: false });
    const path = `/api/automations/${automation.id}`;
    const invalidCreates: Array<{ json: JsonObject; field: string }> = [
      { json: {}, field: 'agent_id' },
      { json: { ...automationInput(owner.agent.id) }, field: 'job_name' },
      { json: { ...automationInput(owner.agent.id), job_name: ' ' }, field: 'job_name' },
      { json: { ...automationInput(owner.agent.id), schedule: 'not cron' }, field: 'schedule' },
      { json: { ...automationInput(owner.agent.id), user_prompt: null }, field: 'user_prompt' },
      {
        json: { ...automationInput(owner.agent.id), agent_id: other.agent.id + 1000 },
        field: 'agent_id',
      },
      { json: { ...automationInput(owner.agent.id), agent_id: 'not an id' }, field: 'agent_id' },
      { json: { ...automationInput(owner.agent.id), enabled: null }, field: 'enabled' },
      { json: { ...automationInput(owner.agent.id), can_overlap: 'yes' }, field: 'can_overlap' },
    ];

    // When creation, validation, and an otherwise valid rename with a new owner are rejected.
    for (const { json, field } of invalidCreates) {
      const response = await bed.request('/api/automations', { method: 'POST', json });
      expect(response.status, field).toBe(422);
      expect(await response.json()).toMatchObject({ errors: { [field]: expect.any(Array) } });
    }
    const transfer = await bed.request(path, {
      method: 'PATCH',
      json: { agent_id: other.agent.id, session_id: other.session.id, job_name: 'Must not save' },
    });
    expect(transfer.status).toBe(422);
    expect(await transfer.json()).toMatchObject({ errors: { agent_id: ['cannot be changed'] } });
    const invalidEdit = await bed.request(path, {
      method: 'PUT',
      json: { schedule: '61 * * * * *', job_name: 'Must not save either' },
    });
    expect(invalidEdit.status).toBe(422);
    expect(await invalidEdit.json()).toMatchObject({ errors: { schedule: ['is invalid'] } });
    await bed.restart();

    // Then no rejected request persists a partial change, extra session, or runtime.
    expect(await bed.json(path)).toEqual({ automation });
    expect(await bed.json('/api/automations')).toEqual({ automations: [automation] });
    const { sessions, total } = await bed.json<SessionPage>('/api/ui/sessions');
    expect(total).toBe(2);
    expect(sessions.map((session) => session.id).sort()).toEqual(
      [owner.session.id, other.session.id].sort(),
    );
    expect(bed.pi.records()).toEqual([]);
  },
);
