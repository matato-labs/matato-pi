import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import type { Session } from '../src/domain/sessions/index.js';
import { apiFixture } from './apiFixture.js';

test('external registration preserves exact errors and never launches for incomplete bodies', async () => {
  const { app, services, root } = await apiFixture();
  const create = vi.spyOn(services.sessions, 'createGeneral');
  const incomplete = await app.inject({ method: 'POST', url: '/api/sessions', payload: { path: '/tmp' } });
  expect(incomplete.statusCode).toBe(422);
  expect(incomplete.json()).toEqual({ error: 'session_file is required to register a session' });
  expect((await app.inject({ method: 'POST', url: '/api/sessions', payload: { session_file: null } })).json()).toEqual({
    error: 'Session file not found',
  });
  expect(create).not.toHaveBeenCalled();
  const file = join(root, 'history', 'registered.jsonl');
  writeFileSync(file, '{}');
  const registered = await app.inject({
    method: 'POST',
    url: '/api/sessions',
    payload: { session_file: file, name: 'Terminal', pi_session_id: 'pi123', relative_project: 'ignored' },
  });
  expect(registered.statusCode).toBe(201);
  expect(registered.json<{ session: Session }>().session).toMatchObject({
    name: 'Terminal',
    source: 'extension',
    status: 'stopped',
    session_file: file,
    pi_session_id: 'pi123',
  });
  const duplicate = await app.inject({
    method: 'POST',
    url: '/api/sessions',
    payload: { session_file: file, name: 'Renamed' },
  });
  expect(duplicate.json<{ session: Session }>().session.id).toBe(registered.json<{ session: Session }>().session.id);
  const invalid = await app.inject({
    method: 'POST',
    url: '/api/sessions',
    payload: { session_file: file, pi_session_id: { nope: true } },
  });
  expect(invalid.json()).toEqual({ errors: { pi_session_id: ['is invalid'] } });
  expect(
    (await app.inject({ method: 'POST', url: '/api/sessions', payload: { session_file: '/etc/passwd' } })).json(),
  ).toEqual({ error: 'Invalid session path' });
});

test('UI sessions read snapshots without opening Pi, filter, mutate metadata and use durable turns', async () => {
  const { app, services, repository } = await apiFixture();
  const agent = services.agents.create({ name: 'Assistant' });
  const session = await services.sessions.createForAgent(agent.id, { start: false });
  const open = vi.spyOn(services.sessions, 'open');
  const snapshot = await app.inject(`/api/ui/sessions/${session.id}/snapshot`);
  expect(snapshot.statusCode).toBe(200);
  expect(snapshot.json()).toMatchObject({ sequence: 0, metadata: { id: session.id }, view: { messages: [] } });
  expect(open).not.toHaveBeenCalled();
  const renamed = await app.inject({
    method: 'PATCH',
    url: `/api/ui/sessions/${session.id}`,
    payload: { name: 'Research', pinned_at: '2026-01-01T00:00:00Z' },
  });
  expect(renamed.json<{ session: Session }>().session.name).toBe('Research');
  const page = await app.inject(`/api/ui/sessions?agent_id=${agent.id}&search=Research&archived=false&page=1`);
  expect(page.json()).toMatchObject({ total: 1, page: 1, page_size: 50 });
  const raw = vi.spyOn(services.sessions, 'command');
  const prompt = await app.inject({
    method: 'POST',
    url: `/api/ui/sessions/${session.id}/command`,
    payload: { type: 'prompt', message: 'Hello' },
  });
  expect(prompt.statusCode).toBe(204);
  expect(repository.turns(session.id)[0]).toMatchObject({ source_kind: 'web', input: { message: 'Hello' } });
  expect(raw).not.toHaveBeenCalled();
  const follow = await app.inject({
    method: 'POST',
    url: `/api/ui/sessions/${session.id}/command`,
    payload: { type: 'follow_up', message: 'More' },
  });
  expect(follow.statusCode).toBe(204);
  expect(repository.turns(session.id)).toHaveLength(2);
  expect((await app.inject({ method: 'POST', url: `/api/ui/sessions/${session.id}/stop` })).statusCode).toBe(204);
  expect((await app.inject({ method: 'DELETE', url: `/api/ui/sessions/${session.id}` })).statusCode).toBe(204);
  expect(services.sessions.get(session.id)).toBeNull();
});

test('general creation and UI command validation retain the expected envelopes', async () => {
  const { app } = await apiFixture();
  const result = await app.inject({ method: 'POST', url: '/api/sessions', payload: {} });
  expect(result.statusCode).toBe(201);
  const session = result.json<{ session: Session }>().session;
  expect(session).toMatchObject({ source: 'general', name: 'New session' });
  const malformed = await app.inject({
    method: 'POST',
    url: `/api/ui/sessions/${session.id}/command`,
    payload: { type: 'prompt', message: 42 },
  });
  expect(malformed.statusCode).toBe(422);
  expect(
    (
      await app.inject({
        method: 'POST',
        url: `/api/ui/sessions/${session.id}/respond`,
        payload: { type: 'extension_ui_response', id: 'gone', confirmed: true },
      })
    ).statusCode,
  ).toBe(409);
  expect((await app.inject('/api/ui/sessions/missing/snapshot')).statusCode).toBe(404);
  expect((await app.inject('/api/ui/models')).statusCode).toBe(200);
});
