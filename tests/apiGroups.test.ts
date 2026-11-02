import { expect, test } from 'vitest';

import type { Group, GroupSnapshot } from '../src/domain/groups/index.js';
import { apiFixture } from './apiFixture.js';

test('groups persist membership, explicit recipients, and archived history through the API', async () => {
  const { app, services } = await apiFixture();
  const planner = services.agents.create({ name: 'Planner' });
  const reviewer = services.agents.create({ name: 'Reviewer' });
  const created = await app.inject({
    method: 'POST',
    url: '/api/ui/groups',
    payload: { name: 'Release plan', agent_ids: [planner.id, reviewer.id] },
  });

  expect(created.statusCode).toBe(201);

  const { group } = created.json<{ group: Group }>();
  const url = `/api/ui/groups/${group.id}`;
  const payload = {
    request_key: 'release-review',
    message: '@Planner @Reviewer check the release plan',
    recipient_ids: [planner.id, reviewer.id],
  };
  const accepted = await app.inject({ method: 'POST', url: `${url}/messages`, payload });

  expect(accepted.statusCode).toBe(202);
  expect((await app.inject('/api/ui/groups')).json()).toMatchObject({
    groups: [{ id: group.id, name: 'Release plan' }],
  });

  const snapshot = (await app.inject(url)).json<GroupSnapshot>();

  expect(snapshot.group.members.map((member) => member.agent_id)).toEqual([
    planner.id,
    reviewer.id,
  ]);
  expect(snapshot.messages).toMatchObject([{ role: 'user', text: payload.message }]);
  expect(snapshot.jobs.map((job) => job.agent_id)).toEqual([planner.id, reviewer.id]);
  expect((await app.inject({ method: 'POST', url: `${url}/messages`, payload })).json()).toEqual(
    accepted.json(),
  );
  expect((await app.inject(url)).json<GroupSnapshot>().messages).toHaveLength(1);

  expect(
    (await app.inject({ method: 'PATCH', url, payload: { archived: true } })).json(),
  ).toMatchObject({ group: { id: group.id, archived_at: expect.any(String) } });
  expect((await app.inject(url)).json<GroupSnapshot>().messages).toHaveLength(1);
  expect(
    (
      await app.inject({
        method: 'POST',
        url: `${url}/messages`,
        payload: { ...payload, request_key: 'new-work' },
      })
    ).statusCode,
  ).toBe(409);
  expect((await app.inject({ method: 'POST', url: `${url}/messages`, payload })).json()).toEqual(
    accepted.json(),
  );
  expect(
    (await app.inject({ method: 'PATCH', url, payload: { archived: false } })).json(),
  ).toMatchObject({ group: { archived_at: null } });
});

test('group routes reject invalid input and never expose unexpected failures', async () => {
  const { app, services } = await apiFixture();
  const a = services.agents.create({ name: 'A' });
  const b = services.agents.create({ name: 'B' });
  const outsider = services.agents.create({ name: 'Outsider' });

  for (const payload of [
    { name: 'Only one bot', agent_ids: [a.id] },
    { name: 'Duplicates', agent_ids: [a.id, a.id] },
    { name: '   ', agent_ids: [a.id, b.id] },
    { name: 'Wrong type', agent_ids: [String(a.id), b.id] },
    { name: 'Extra fields', agent_ids: [a.id, b.id], instructions: 'not allowed' },
  ]) {
    expect((await app.inject({ method: 'POST', url: '/api/ui/groups', payload })).statusCode).toBe(
      422,
    );
  }

  const group = services.groups.create({ name: 'Valid group', agent_ids: [a.id, b.id] });
  const url = `/api/ui/groups/${group.id}/messages`;

  for (const recipient_ids of [[], [outsider.id], [a.id, a.id]]) {
    const response = await app.inject({
      method: 'POST',
      url,
      payload: { request_key: 'invalid', message: 'Review', recipient_ids },
    });

    expect(response.statusCode).toBe(422);
  }

  services.agents.archive(b.id);
  expect(
    (
      await app.inject({
        method: 'POST',
        url,
        payload: { request_key: 'archived', message: 'Review', recipient_ids: [b.id] },
      })
    ).statusCode,
  ).toBe(422);
  expect(services.groups.get(group.id).messages).toEqual([]);
  expect((await app.inject('/api/ui/groups/missing')).statusCode).toBe(404);
});
