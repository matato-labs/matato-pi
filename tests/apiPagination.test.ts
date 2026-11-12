import { expect, test } from 'vitest';

import type { SessionRecord } from '../src/shared/apiTypes.ts';
import { apiFixture } from './apiFixture.ts';

test('pagination counts conversations across bots past the page cap and preserves ordering', async () => {
  const { app, services, repository } = await apiFixture();
  const sessionIds: Array<string> = [];

  for (let index = 0; index < 123; index++) {
    const agent = services.agents.create({ name: `Bot ${index}` });
    const session = repository.list({ agentId: agent.id })[0]!;
    sessionIds.push(session.id);

    repository.update(session.id, {
      name: index === 122 ? 'Different' : 'Matching',
      ...(index === 121 ? { archived_at: '2026-01-01T00:00:00Z' } : {}),
      last_activity_at: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
    });
  }

  const response = await app.inject('/api/ui/sessions?search=Matching&archived=false&page=3');

  expect(response.statusCode).toBe(200);

  const page = response.json<{
    sessions: Array<SessionRecord>;
    total: number;
    page: number;
    page_size: number;
  }>();

  expect(page).toMatchObject({ total: 121, page: 3, page_size: 50 });
  expect(page.sessions).toHaveLength(21);
  expect(page.sessions.map((session) => session.id)).toEqual(sessionIds.slice(0, 21).reverse());

  const archived = await app.inject('/api/ui/sessions?search=Matching&archived=true&page=1');

  expect(archived.json()).toMatchObject({ total: 1, sessions: [{ name: 'Matching' }] });
});
