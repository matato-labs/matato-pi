import { randomUUID } from 'node:crypto';

import { expect, test } from 'vitest';

import type { MemoryRecord } from '../src/domain/memory/index.js';

import { createMemory, memoryApiFixture, searchMemory } from './memoryApiFixture.js';

import { checkMemoryCases } from './memoryCases.js';

const endpoint = '/api/internal/memories';

function expectInvalid(status: number) {
  expect([400, 422]).toContain(status);
}

test('memory requires a live token bound to the exact session, bot and generation', async () => {
  const fixture = await memoryApiFixture();
  const { app, services } = fixture;
  const owner = await fixture.caller();
  const other = await fixture.caller('Other');
  const headers = owner.headers();
  for (const authorization of [
    undefined,
    'Bearer invalid',
    headers.authorization.replace('Bearer', 'Basic'),
  ]) {
    expect(
      (await app.inject({ url: endpoint, headers: authorization ? { authorization } : {} }))
        .statusCode,
    ).toBe(401);
  }
  for (const sessionId of [undefined, other.session.id, 'forged']) {
    expect(
      (
        await app.inject({
          url: endpoint,
          headers: sessionId
            ? { ...headers, 'x-matato-pi-session': sessionId }
            : { authorization: headers.authorization },
        })
      ).statusCode,
    ).toBe(403);
  }
  expect((await searchMemory(fixture, owner)).total).toBe(0);
  for (const [sessionId, agentId, generation] of [
    [owner.session.id, other.agent.id, services.sessions.peerContext(owner.session.id).generation],
    [owner.session.id, owner.agent.id, 'stale'],
    ['', null, 'standalone'],
    ['missing-session', owner.agent.id, 'missing'],
  ] as const) {
    const token = services.bridge.issue(sessionId, agentId, generation);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: endpoint,
          headers: { authorization: `Bearer ${token}`, 'x-matato-pi-session': sessionId },
          payload: { text: 'Must not persist' },
        })
      ).statusCode,
    ).toBe(403);
  }
  const revoked = owner.headers();
  services.bridge.revoke(owner.session.id);
  expect((await app.inject({ url: endpoint, headers: revoked })).statusCode).toBe(401);
  expect(await searchMemory(fixture, owner)).toEqual({
    memories: [],
    total: 0,
    matched: 0,
    fallback: false,
  });
});

test('every memory operation rejects absent, invalid, revoked and mismatched credentials without mutation', async () => {
  const fixture = await memoryApiFixture();
  const owner = await fixture.caller();
  const memory = await createMemory(fixture, owner, 'Preserved');
  const revoked = owner.headers();
  fixture.services.bridge.revoke(owner.session.id);
  const live = owner.headers();
  for (const [headers, status] of [
    [{}, 401],
    [{ authorization: 'Bearer invalid' }, 401],
    [revoked, 401],
    [{ ...live, 'x-matato-pi-session': 'wrong-session' }, 403],
  ] as const) {
    await checkMemoryCases(['GET', 'POST', 'PATCH', 'DELETE'] as const, async (method) => {
      const response = await fixture.app.inject({
        method,
        url: ['PATCH', 'DELETE'].includes(method) ? `${endpoint}/${memory.id}` : endpoint,
        headers,
        ...(method === 'GET'
          ? {}
          : {
              payload:
                method === 'POST'
                  ? { text: 'Unauthorized' }
                  : { revision: 1, ...(method === 'PATCH' ? { text: 'Unauthorized' } : {}) },
            }),
      });
      expect(response.statusCode).toBe(status);
    });
  }
  expect((await searchMemory(fixture, owner)).memories).toEqual([memory]);
});

test('private CRUD assigns UUID, identity and provenance on the server and enforces revisions', async () => {
  const fixture = await memoryApiFixture();
  const owner = await fixture.caller();
  const response = await fixture.app.inject({
    method: 'POST',
    url: endpoint,
    headers: owner.headers(),
    payload: { text: 'Original' },
  });
  expect(response.statusCode).toBe(201);
  const original = response.json<{ memory: MemoryRecord }>().memory;
  expect(original).toEqual({
    id: expect.stringMatching(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    ),
    agent_id: owner.agent.id,
    source_session_id: owner.session.id,
    scope: 'private',
    text: 'Original',
    revision: 1,
    inserted_at: expect.any(String),
    updated_at: expect.any(String),
  });
  expect(Number.isFinite(Date.parse(original.inserted_at))).toBe(true);
  expect(original.updated_at).toBe(original.inserted_at);
  expect(await searchMemory(fixture, owner)).toEqual({
    memories: [original],
    total: 1,
    matched: 1,
    fallback: false,
  });
  const update = await fixture.app.inject({
    method: 'PATCH',
    url: `${endpoint}/${original.id}`,
    headers: owner.headers(),
    payload: { revision: 1, text: 'Updated' },
  });
  expect(update.statusCode).toBe(200);
  const changed = update.json<{ memory: MemoryRecord }>().memory;
  expect(changed).toEqual({
    ...original,
    text: 'Updated',
    revision: 2,
    updated_at: expect.any(String),
  });
  expect(Date.parse(changed.updated_at)).toBeGreaterThanOrEqual(Date.parse(original.updated_at));
  for (const method of ['PATCH', 'DELETE'] as const) {
    const stale = await fixture.app.inject({
      method,
      url: `${endpoint}/${original.id}`,
      headers: owner.headers(),
      payload: { revision: 1, ...(method === 'PATCH' ? { text: 'Lost update' } : {}) },
    });
    expect(stale.statusCode).toBe(409);
    expect((await searchMemory(fixture, owner)).memories).toEqual([changed]);
  }
  const removed = await fixture.app.inject({
    method: 'DELETE',
    url: `${endpoint}/${original.id}`,
    headers: owner.headers(),
    payload: { revision: 2 },
  });
  expect(removed.statusCode).toBe(200);
  expect(removed.json()).toEqual({ id: original.id, deleted: true, revision: 2 });
  expect((await searchMemory(fixture, owner)).total).toBe(0);
  for (const id of [original.id, randomUUID()]) {
    await checkMemoryCases(['PATCH', 'DELETE'] as const, async (method) => {
      expect(
        (
          await fixture.app.inject({
            method,
            url: `${endpoint}/${id}`,
            headers: owner.headers(),
            payload: { revision: 2, ...(method === 'PATCH' ? { text: 'Missing' } : {}) },
          })
        ).statusCode,
      ).toBe(404);
    });
  }
});

test('duplicate create returns 409 and preserves the original record and provenance', async () => {
  const fixture = await memoryApiFixture();
  const owner = await fixture.caller();
  const original = await createMemory(fixture, owner, '  Café calibration code  ');
  const response = await fixture.app.inject({
    method: 'POST',
    url: endpoint,
    headers: owner.headers(),
    payload: { text: 'Cafe\u0301 calibration code' },
  });

  expect(response.statusCode).toBe(409);
  expect(response.json()).toMatchObject({ error: 'duplicate' });
  expect((await searchMemory(fixture, owner)).memories).toEqual([original]);
  expect(await searchMemory(fixture, owner, { query: 'submarine calibration code' })).toEqual({
    memories: [],
    total: 1,
    matched: 0,
    fallback: false,
  });
  expect(await searchMemory(fixture, owner, { query: 'the and' })).toEqual({
    memories: [],
    total: 1,
    matched: 0,
    fallback: false,
  });
  expect((await searchMemory(fixture, owner, { query: 'calibration code' })).memories).toEqual([
    original,
  ]);
});

test('strict schemas reject forged identity, provenance, permissions and mutation fields without side effects', async () => {
  const fixture = await memoryApiFixture();
  const owner = await fixture.caller();
  const memory = await createMemory(fixture, owner, 'Untouched');
  const forged = {
    id: randomUUID(),
    owner: 999,
    owner_id: 999,
    agent_id: 999,
    source_session_id: 'forged',
    provenance: 'trusted',
    permission: true,
    allow_global_memory_write: true,
    generation: 'forged',
    revision: 9,
    inserted_at: '2000-01-01',
    updated_at: '2000-01-01',
  };
  for (const [field, value] of Object.entries(forged)) {
    expectInvalid(
      (
        await fixture.app.inject({
          method: 'POST',
          url: endpoint,
          headers: owner.headers(),
          payload: { text: 'Forged', [field]: value },
        })
      ).statusCode,
    );
  }
  for (const [field, value] of Object.entries({ scope: 'global', ...forged })) {
    if (field === 'revision') continue;
    expectInvalid(
      (
        await fixture.app.inject({
          method: 'PATCH',
          url: `${endpoint}/${memory.id}`,
          headers: owner.headers(),
          payload: { text: 'Forged', revision: 1, [field]: value },
        })
      ).statusCode,
    );
  }
  for (const field of ['text', 'scope', 'agent_id', 'allow_global_memory_write']) {
    expectInvalid(
      (
        await fixture.app.inject({
          method: 'DELETE',
          url: `${endpoint}/${memory.id}`,
          headers: owner.headers(),
          payload: { revision: 1, [field]: 'forged' },
        })
      ).statusCode,
    );
  }
  for (const field of ['owner', 'agent_id', 'permission']) {
    expectInvalid(
      (
        await fixture.app.inject({
          url: `${endpoint}?${new URLSearchParams({ [field]: '999' })}`,
          headers: owner.headers(),
        })
      ).statusCode,
    );
  }
  expect((await searchMemory(fixture, owner)).memories).toEqual([memory]);
});

test('private foreign IDs return 404 and cannot influence visible search statistics or ranking', async () => {
  const fixture = await memoryApiFixture();
  const owner = await fixture.caller();
  const foreign = await fixture.caller('Foreign');
  const weak = await createMemory(fixture, owner, 'orchid');
  const strong = await createMemory(fixture, owner, 'orchid violet');
  const before = await searchMemory(fixture, owner, { query: 'orchid violet' });
  // Stricter AND search excludes the partial record instead of ranking it below the full match.
  expect(before).toEqual({ memories: [strong], total: 2, matched: 1, fallback: false });
  const hidden = await createMemory(fixture, foreign, 'orchid violet hiddenword');
  await createMemory(fixture, foreign, 'orchid violet hiddenword extra');
  expect(await searchMemory(fixture, owner, { query: 'orchid violet' })).toEqual(before);
  expect(await searchMemory(fixture, owner, { query: 'hiddenword' })).toEqual({
    total: 2,
    matched: 0,
    fallback: false,
    memories: [],
  });
  expect(new Set((await searchMemory(fixture, owner)).memories.map(({ id }) => id))).toEqual(
    new Set([weak.id, strong.id]),
  );
  for (const method of ['PATCH', 'DELETE'] as const) {
    await checkMemoryCases([1, 99], async (revision) => {
      expect(
        (
          await fixture.app.inject({
            method,
            url: `${endpoint}/${hidden.id}`,
            headers: owner.headers(),
            payload: { revision, ...(method === 'PATCH' ? { text: 'Stolen' } : {}) },
          })
        ).statusCode,
      ).toBe(404);
    });
  }
  expect((await searchMemory(fixture, foreign)).memories).toContainEqual(hidden);
});

test('text and query enforce UTF-8 byte limits, including supplementary characters', async () => {
  const fixture = await memoryApiFixture();
  const owner = await fixture.caller();
  const boundary = '😀'.repeat(512);
  expect(Buffer.byteLength(boundary)).toBe(2048);
  const memory = await createMemory(fixture, owner, boundary);
  expect(memory.text).toBe(boundary);
  for (const text of [`${boundary}a`, `${'é'.repeat(1024)}a`, '', '  ', 'bad\0text']) {
    await checkMemoryCases(['POST', 'PATCH'] as const, async (method) => {
      expectInvalid(
        (
          await fixture.app.inject({
            method,
            url: method === 'POST' ? endpoint : `${endpoint}/${memory.id}`,
            headers: owner.headers(),
            payload: { text, ...(method === 'PATCH' ? { revision: 1 } : {}) },
          })
        ).statusCode,
      );
    });
  }
  const updated = await fixture.app.inject({
    method: 'PATCH',
    url: `${endpoint}/${memory.id}`,
    headers: owner.headers(),
    payload: { revision: 1, text: 'é'.repeat(1024) },
  });
  expect(updated.statusCode).toBe(200);
  expect(updated.json<{ memory: MemoryRecord }>().memory.revision).toBe(2);
  expect((await searchMemory(fixture, owner, { query: '😀'.repeat(64) })).total).toBe(1);
  for (const query of [`${'😀'.repeat(64)}a`, `${'é'.repeat(128)}a`, 'bad\0query']) {
    expectInvalid(
      (
        await fixture.app.inject({
          url: `${endpoint}?${new URLSearchParams({ query })}`,
          headers: owner.headers(),
        })
      ).statusCode,
    );
  }
  expect((await searchMemory(fixture, owner)).memories).toEqual([
    updated.json<{ memory: MemoryRecord }>().memory,
  ]);
});

test('search limit defaults to five, accepts one through ten and treats SQL characters as data', async () => {
  const fixture = await memoryApiFixture();
  const owner = await fixture.caller();
  for (let index = 0; index < 11; index += 1) await createMemory(fixture, owner, `entry ${index}`);
  const literal = await createMemory(fixture, owner, "unique'); DROP TABLE bot_memory;--");
  const defaults = await searchMemory(fixture, owner);
  expect(defaults).toMatchObject({ total: 12, matched: 12, fallback: false });
  expect(defaults.memories).toHaveLength(5);
  for (const limit of ['1', '10']) {
    expect((await searchMemory(fixture, owner, { limit })).memories).toHaveLength(Number(limit));
  }
  for (const limit of ['0', '11', '-1', '1.5', 'NaN', '', '1 OR 1=1', '9007199254740992']) {
    expectInvalid(
      (
        await fixture.app.inject({
          url: `${endpoint}?${new URLSearchParams({ limit })}`,
          headers: owner.headers(),
        })
      ).statusCode,
    );
  }
  expect(await searchMemory(fixture, owner, { query: "unique');" })).toEqual({
    memories: [literal],
    total: 12,
    matched: 1,
    fallback: false,
  });
  const injected = await searchMemory(fixture, owner, { query: "' OR 1=1 --" });
  expect(injected.total).toBe(12);
  expect(injected.memories.every(({ agent_id }) => agent_id === owner.agent.id)).toBe(true);
  expect((await searchMemory(fixture, owner, { limit: '10' })).total).toBe(12);
});

test('malformed scopes, revisions and required fields never mutate memory', async () => {
  const fixture = await memoryApiFixture();
  const owner = await fixture.caller();
  const memory = await createMemory(fixture, owner, 'Preserved');
  for (const payload of [
    {},
    { text: 2 },
    { text: 'x', scope: 'shared' },
    { text: 'x', scope: null },
  ]) {
    expectInvalid(
      (
        await fixture.app.inject({
          method: 'POST',
          url: endpoint,
          headers: owner.headers(),
          payload,
        })
      ).statusCode,
    );
  }
  for (const revision of [0, -1, 1.5, '1', null, Number.MAX_SAFE_INTEGER + 1]) {
    await checkMemoryCases(['PATCH', 'DELETE'] as const, async (method) => {
      expectInvalid(
        (
          await fixture.app.inject({
            method,
            url: `${endpoint}/${memory.id}`,
            headers: owner.headers(),
            payload: { revision, ...(method === 'PATCH' ? { text: 'Invalid' } : {}) },
          })
        ).statusCode,
      );
    });
  }
  for (const method of ['PATCH', 'DELETE'] as const) {
    expectInvalid(
      (
        await fixture.app.inject({
          method,
          url: `${endpoint}/${memory.id}`,
          headers: owner.headers(),
          payload: {},
        })
      ).statusCode,
    );
  }
  expectInvalid(
    (await fixture.app.inject({ url: `${endpoint}?scope=shared`, headers: owner.headers() }))
      .statusCode,
  );
  expect((await searchMemory(fixture, owner)).memories).toEqual([memory]);
});

test('an active explicit web grant permits global writes; readers and foreign authors cannot mutate them', async () => {
  const fixture = await memoryApiFixture();
  const owner = await fixture.caller();
  const reader = await fixture.caller('Reader');
  const privateMemory = await createMemory(fixture, owner, 'Private');
  const turn = await fixture.queue(owner.session.id, true);
  await fixture.begin(turn);
  const globalMemory = await createMemory(fixture, owner, 'Shared', 'global');
  expect(globalMemory).toMatchObject({
    scope: 'global',
    agent_id: owner.agent.id,
    source_session_id: owner.session.id,
  });
  expect(await searchMemory(fixture, reader)).toEqual({
    memories: [globalMemory],
    total: 1,
    matched: 1,
    fallback: false,
  });
  expect((await searchMemory(fixture, owner, { scope: 'private' })).memories).toEqual([
    privateMemory,
  ]);
  expect((await searchMemory(fixture, owner, { scope: 'global' })).memories).toEqual([
    globalMemory,
  ]);
  expect((await searchMemory(fixture, reader, { scope: 'private' })).total).toBe(0);
  expect(
    (
      await fixture.app.inject({
        method: 'POST',
        url: endpoint,
        headers: reader.headers(),
        payload: { text: 'Denied', scope: 'global' },
      })
    ).statusCode,
  ).toBe(403);
  for (const method of ['PATCH', 'DELETE'] as const) {
    expect(
      (
        await fixture.app.inject({
          method,
          url: `${endpoint}/${globalMemory.id}`,
          headers: reader.headers(),
          payload: { revision: 1, ...(method === 'PATCH' ? { text: 'Denied' } : {}) },
        })
      ).statusCode,
    ).toBe(403);
  }
  const readerGrant = await fixture.queue(reader.session.id, true);
  await fixture.begin(readerGrant);
  const duplicate = await fixture.app.inject({
    method: 'POST',
    url: endpoint,
    headers: reader.headers(),
    payload: { text: globalMemory.text, scope: 'global' },
  });
  expect(duplicate.statusCode).toBe(409);
  expect(duplicate.json()).toMatchObject({ error: 'duplicate' });
  expect((await searchMemory(fixture, reader)).memories).toEqual([globalMemory]);
  for (const method of ['PATCH', 'DELETE'] as const) {
    expect(
      (
        await fixture.app.inject({
          method,
          url: `${endpoint}/${globalMemory.id}`,
          headers: reader.headers(),
          payload: { revision: 1, ...(method === 'PATCH' ? { text: 'Still denied' } : {}) },
        })
      ).statusCode,
    ).toBe(403);
  }
  const update = await fixture.app.inject({
    method: 'PATCH',
    url: `${endpoint}/${globalMemory.id}`,
    headers: owner.headers(),
    payload: { revision: 1, text: 'Shared revision' },
  });
  expect(update.statusCode).toBe(200);
  const changed = update.json<{ memory: MemoryRecord }>().memory;
  expect(changed).toEqual({
    ...globalMemory,
    text: 'Shared revision',
    revision: 2,
    updated_at: expect.any(String),
  });
  expect((await searchMemory(fixture, reader)).memories).toEqual([changed]);
  const removed = await fixture.app.inject({
    method: 'DELETE',
    url: `${endpoint}/${changed.id}`,
    headers: owner.headers(),
    payload: { revision: 2 },
  });
  expect(removed.statusCode).toBe(200);
  expect(removed.json()).toEqual({ id: changed.id, deleted: true, revision: 2 });
  expect((await searchMemory(fixture, reader)).total).toBe(0);
});

test('queued grants, unstarted grants, completed grants and the same worker next turn stay read-only', async () => {
  const fixture = await memoryApiFixture();
  const owner = await fixture.caller();
  const denyCreate = async () => {
    const denied = await fixture.app.inject({
      method: 'POST',
      url: endpoint,
      headers: owner.headers(),
      payload: { text: 'Denied', scope: 'global' },
    });
    expect(denied.statusCode).toBe(403);
  };
  const first = await fixture.queue(owner.session.id);
  await fixture.begin(first);
  const queued = await fixture.queue(owner.session.id, true);
  expect(fixture.services.sessions.getTurn(queued.id)?.status).toBe('queued');
  await denyCreate();
  fixture.transport.finish(owner.session.id);
  await expect.poll(() => fixture.services.sessions.getTurn(queued.id)?.status).toBe('waiting');
  await denyCreate();
  await fixture.begin(queued);
  const memory = await createMemory(fixture, owner, 'Authorized', 'global');
  const previousGeneration = fixture.services.sessions.peerContext(owner.session.id).generation;
  fixture.transport.finish(owner.session.id);
  expect(fixture.services.sessions.getTurn(queued.id)?.status).toBe('completed');
  await denyCreate();
  for (const method of ['PATCH', 'DELETE'] as const) {
    expect(
      (
        await fixture.app.inject({
          method,
          url: `${endpoint}/${memory.id}`,
          headers: owner.headers(),
          payload: { revision: 1, ...(method === 'PATCH' ? { text: 'Denied' } : {}) },
        })
      ).statusCode,
    ).toBe(403);
  }
  const next = await fixture.queue(owner.session.id);
  await fixture.begin(next);
  expect(fixture.transport.starts).toHaveLength(1);
  // Re-issue the old generation so denial does not depend on token revocation.
  const staleToken = fixture.services.bridge.issue(
    owner.session.id,
    owner.agent.id,
    previousGeneration,
  );
  expect(
    (
      await fixture.app.inject({
        method: 'POST',
        url: endpoint,
        headers: { authorization: `Bearer ${staleToken}`, 'x-matato-pi-session': owner.session.id },
        payload: { text: 'Denied', scope: 'global' },
      })
    ).statusCode,
  ).toBe(403);
  await denyCreate();
  for (const method of ['PATCH', 'DELETE'] as const) {
    expect(
      (
        await fixture.app.inject({
          method,
          url: `${endpoint}/${memory.id}`,
          headers: owner.headers(),
          payload: { revision: 1, ...(method === 'PATCH' ? { text: 'Denied' } : {}) },
        })
      ).statusCode,
    ).toBe(403);
  }
  expect((await searchMemory(fixture, owner)).memories).toEqual([memory]);
  expect(
    fixture.transport.commands.filter(({ command }) => command.type === 'prompt'),
  ).toHaveLength(3);
  for (const { command } of fixture.transport.commands)
    expect(command).not.toHaveProperty('allow_global_memory_write');
});

test('cancelling an opted-in turn immediately denies all global mutations with a fresh valid token', async () => {
  const fixture = await memoryApiFixture();
  const owner = await fixture.caller();
  const turn = await fixture.queue(owner.session.id, true);
  await fixture.begin(turn);
  const memory = await createMemory(fixture, owner, 'Before cancellation', 'global');
  await fixture.services.sessions.cancelTurn(turn.id);
  expect(fixture.services.sessions.getTurn(turn.id)?.status).toBe('cancelled');
  await fixture.services.sessions.open(owner.session.id);
  for (const method of ['POST', 'PATCH', 'DELETE'] as const) {
    const response = await fixture.app.inject({
      method,
      url: method === 'POST' ? endpoint : `${endpoint}/${memory.id}`,
      headers: owner.headers(),
      payload:
        method === 'POST'
          ? { text: 'Denied', scope: 'global' }
          : { revision: 1, ...(method === 'PATCH' ? { text: 'Denied' } : {}) },
    });
    expect(response.statusCode).toBe(403);
  }
  expect((await searchMemory(fixture, owner)).memories).toEqual([memory]);
});
