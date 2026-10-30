import { expect, test } from 'vitest';
import type { Session } from '../src/domain/sessions/index.js';
import { apiFixture } from './apiFixture.js';

test('pagination counts all matches past the repository page cap and preserves ordering', async () => {
  const { app, services, repository } = await apiFixture();
  const base = await services.sessions.createGeneral({ start: false, name: 'Matching' });
  repository.delete(base.id);
  for (let index = 0; index < 121; index++) repository.insert({ ...base, id: `test${String(index).padStart(8, '0')}` });
  repository.insert({ ...base, id: 'archived0001', archived_at: '2026-01-01T00:00:00Z' });
  repository.insert({ ...base, id: 'excluded0001', name: 'Different' });
  const response = await app.inject('/api/ui/sessions?agent_id=&search=Matching&archived=false&page=3');
  expect(response.statusCode).toBe(200);
  const page = response.json<{ sessions: Array<Session>; total: number; page: number; page_size: number }>();
  expect(page).toMatchObject({ total: 121, page: 3, page_size: 50 });
  expect(page.sessions).toHaveLength(21);
  expect(page.sessions[0].id).toBe('test00000020');
  expect(page.sessions.at(-1)?.id).toBe('test00000000');
  const archived = await app.inject('/api/ui/sessions?agent_id=&search=Matching&archived=true&page=1');
  expect(archived.json()).toMatchObject({ total: 1, sessions: [{ id: 'archived0001' }] });
});
