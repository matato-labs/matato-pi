import { afterEach, expect, test, vi } from 'vitest';

import type { MemoryRecord } from '../src/domain/memory/index.js';

import { createMemory } from './memoryApiFixture.js';
import { memoryToolsApiFixture, searchToolMemory, toolReceipt } from './memoryToolsApiFixture.js';

afterEach(() => vi.unstubAllEnvs());

test('compiled production tools use real HTTP and SQLite for references, CAS and original-ID CRUD', async () => {
  const fixture = await memoryToolsApiFixture();
  const owner = await fixture.caller();
  const tools = fixture.connect(owner);
  const created = await tools.memoryCreateTool.execute('create', {
    text: 'Synthetic quartz valve Q17',
  });

  expect(created.isError).toBe(false);
  const original = fixture.stored()[0];

  expect(toolReceipt(created)).toEqual({
    memory: { ...original, source_session_id: '[redacted]' },
  });
  expect(original).toMatchObject({
    agent_id: owner.agent.id,
    source_session_id: owner.session.id,
    scope: 'private',
    revision: 1,
  });
  expect(fixture.stored()).toEqual([original]);
  const duplicate = await tools.memoryCreateTool.execute('duplicate', { text: original.text });

  expect(duplicate.isError).toBe(true);
  expect(duplicate.content[0].text).toContain('HTTP 409');
  expect(fixture.stored()).toEqual([original]);
  const beforeInvalid = fixture.requests.length;

  expect((await tools.memoryDeleteTool.execute('invalid', { reference: 999 })).isError).toBe(true);
  expect(fixture.requests).toHaveLength(beforeInvalid);
  const { response, memories } = await searchToolMemory(tools, 'quartz');

  expect(response.isError).toBe(false);
  expect(memories).toEqual([
    { ...original, source_session_id: '[redacted]', reference: expect.any(Number) },
  ]);
  const update = await tools.memoryUpdateTool.execute('update', {
    reference: memories[0].reference,
    text: 'Synthetic quartz valve Q18',
  });
  const changed = fixture.stored()[0];

  expect(update.isError).toBe(false);
  expect(toolReceipt(update)).toEqual({ memory: { ...changed, source_session_id: '[redacted]' } });
  expect(changed).toEqual({
    ...original,
    text: 'Synthetic quartz valve Q18',
    revision: 2,
    updated_at: expect.any(String),
  });
  expect(fixture.stored()).toEqual([changed]);
  const stale = await fixture.app.inject({
    method: 'DELETE',
    url: `/api/internal/memories/${original.id}`,
    headers: owner.headers(),
    payload: { revision: 1 },
  });

  expect(stale.statusCode).toBe(409);
  expect(fixture.stored()).toEqual([changed]);
  fixture.connect(owner);
  const refreshed = await searchToolMemory(tools, 'quartz');
  const removed = await tools.memoryDeleteTool.execute('delete', {
    reference: refreshed.memories[0].reference,
  });

  expect(removed.isError).toBe(false);
  expect(toolReceipt(removed)).toEqual({ id: original.id, deleted: true, revision: 2 });
  expect(fixture.stored()).toEqual([]);
  expect(fixture.requests).toEqual([
    { method: 'POST', url: '/api/internal/memories', status: 201 },
    { method: 'POST', url: '/api/internal/memories', status: 409 },
    { method: 'GET', url: '/api/internal/memories?limit=5&query=quartz', status: 200 },
    { method: 'PATCH', url: `/api/internal/memories/${original.id}`, status: 200 },
    { method: 'GET', url: '/api/internal/memories?limit=5&query=quartz', status: 200 },
    { method: 'DELETE', url: `/api/internal/memories/${original.id}`, status: 200 },
  ]);
});

test('compiled tools report server CAS conflicts and invalidate consumed references without retry', async () => {
  const fixture = await memoryToolsApiFixture();
  const owner = await fixture.caller();
  const original = await createMemory(fixture, owner, 'Synthetic cobalt meter 41');
  const tools = fixture.connect(owner);
  const searched = await searchToolMemory(tools, 'cobalt');
  const concurrent = await fixture.app.inject({
    method: 'PATCH',
    url: `/api/internal/memories/${original.id}`,
    headers: owner.headers(),
    payload: { revision: 1, text: 'Synthetic cobalt meter 42' },
  });

  expect(concurrent.statusCode).toBe(200);
  fixture.connect(owner);
  const before = fixture.requests.length;
  const stale = await tools.memoryUpdateTool.execute('stale', {
    reference: searched.memories[0].reference,
    text: 'Must not overwrite',
  });

  expect(stale.isError).toBe(true);
  expect(stale.content[0].text).toContain('HTTP 409');
  expect(fixture.requests.slice(before)).toEqual([
    { method: 'PATCH', url: `/api/internal/memories/${original.id}`, status: 409 },
  ]);
  expect(
    (
      await tools.memoryDeleteTool.execute('consumed', {
        reference: searched.memories[0].reference,
      })
    ).isError,
  ).toBe(true);
  expect(fixture.requests).toHaveLength(before + 1);
  expect(fixture.stored()).toEqual([concurrent.json<{ memory: MemoryRecord }>().memory]);
});

test('compiled tools preserve foreign privacy, current-turn global grants and live bridge authentication', async () => {
  const fixture = await memoryToolsApiFixture();
  const owner = await fixture.caller();
  const reader = await fixture.caller('Synthetic reader');
  const hidden = await createMemory(fixture, reader, 'Synthetic hidden zircon serial Z6');
  const tools = fixture.connect(owner);

  expect((await searchToolMemory(tools, 'zircon')).memories).toEqual([]);
  expect(
    (
      await tools.memoryCreateTool.execute('denied', {
        text: 'Synthetic shared neon N3',
        scope: 'global',
      })
    ).isError,
  ).toBe(true);
  const turn = await fixture.queue(owner.session.id, true);

  await fixture.begin(turn);
  fixture.connect(owner);
  const created = await tools.memoryCreateTool.execute('global', {
    text: 'Synthetic shared neon N3',
    scope: 'global',
  });
  expect(created.isError).toBe(false);
  const global = fixture.stored().find(({ scope }) => scope === 'global');

  expect(global).toMatchObject({
    agent_id: owner.agent.id,
    source_session_id: owner.session.id,
    revision: 1,
  });
  const readerTools = fixture.connect(reader);
  const visible = await searchToolMemory(readerTools, 'neon');

  expect(visible.memories).toEqual([{ ...global, reference: expect.any(Number) }]);
  const readerGrant = await fixture.queue(reader.session.id, true);

  await fixture.begin(readerGrant);
  fixture.connect(reader);
  const foreign = await readerTools.memoryDeleteTool.execute('foreign', {
    reference: visible.memories[0].reference,
  });

  expect(foreign.isError).toBe(true);
  expect(foreign.content[0].text).toContain('HTTP 403');
  fixture.transport.finish(owner.session.id);
  fixture.connect(owner);
  const current = await searchToolMemory(tools, 'neon');
  const expired = await tools.memoryUpdateTool.execute('expired-grant', {
    reference: current.memories[0].reference,
    text: 'Must not change',
  });

  expect(expired.isError).toBe(true);
  expect(expired.content[0].text).toContain('HTTP 403');
  fixture.services.bridge.revoke(owner.session.id);
  const revoked = await tools.memorySearchTool.execute('revoked', {});

  expect(revoked.isError).toBe(true);
  expect(revoked.content[0].text).toContain('HTTP 401');
  expect(fixture.stored()).toEqual(expect.arrayContaining([hidden, global]));
  expect(fixture.stored()).toHaveLength(2);
});
