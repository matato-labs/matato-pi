import { expect, test } from 'vitest';

import type { Session } from '../src/domain/sessions/index.ts';
import { apiFixture } from './apiFixture.ts';

test('pagination counts conversations across bots past the page cap and preserves ordering', async () => {
  const { app, services, repository } = await apiFixture();

  for (let index = 0; index < 123; index++) {
    const agent = services.agents.create({ name: `Bot ${index}` });
    const session = repository.list({ agentId: agent.id })[0]!;

    repository.update(session.id, {
      name: index === 122 ? 'Different' : 'Matching',
      ...(index === 121 ? { archived_at: '2026-01-01T00:00:00Z' } : {}),
      last_activity_at: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
    });
  }

  const response = await app.inject('/api/ui/sessions?search=Matching&archived=false&page=3');

  expect(response.statusCode).toBe(200);

  const page = response.json<{
    sessions: Array<Session>;
    total: number;
    page: number;
    page_size: number;
  }>();

  expect(page).toMatchObject({ total: 121, page: 3, page_size: 50 });
  expect(page.sessions).toHaveLength(21);
  expect(page.sessions[0]!.last_activity_at).toBe(
    new Date(Date.UTC(2026, 0, 1, 0, 0, 20)).toISOString(),
  );
  expect(page.sessions.at(-1)?.last_activity_at).toBe('2026-01-01T00:00:00.000Z');

  const archived = await app.inject('/api/ui/sessions?search=Matching&archived=true&page=1');

  expect(archived.json()).toMatchObject({ total: 1, sessions: [{ name: 'Matching' }] });
});
