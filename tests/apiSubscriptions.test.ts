import { rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, vi } from 'vitest';

import type { JsonValue } from '../src/domain/subscriptions/index.ts';
import { ApiError } from '../src/server/api/errors.ts';

import { apiFixture } from './apiFixture.ts';

const url = '/api/internal/subscriptions';
const id = 'c9434251-f1b4-4434-b612-20f40fd84ad8';

type Input = { scriptPath: string; config: JsonValue; enabled?: boolean };

async function fixture() {
  const base = await apiFixture();
  const { services } = base;
  const agent = services.agents.create({ name: 'Subscriber' });
  const other = services.agents.create({ name: 'Other' });
  const session = await services.sessions.createForAgent(agent.id);
  const context = services.sessions.peerContext(session.id);
  const token = services.bridge.issue(session.id, agent.id, context.generation);
  const headers = { authorization: `Bearer ${token}`, 'x-matato-pi-session': session.id };
  let record: {
    id: string;
    agent_id: number;
    scriptPath: string;
    config: JsonValue;
    enabled?: boolean;
  } | null = null;
  const get = (ownerId: number, target: string) => {
    if (!record || record.agent_id !== ownerId || record.id !== target)
      throw new ApiError(404, 'Subscription not found');

    return record;
  };
  const subscriptions = {
    list: vi.fn((ownerId: number) => (record?.agent_id === ownerId ? [record] : [])),
    get: vi.fn(get),
    create: vi.fn(async (ownerId: number, input: Input) => {
      record = { id, agent_id: ownerId, ...input };
      return record;
    }),
    update: vi.fn(async (ownerId: number, target: string, input: Partial<Input>) => {
      record = { ...get(ownerId, target), ...input };
      return record;
    }),
    delete: vi.fn(async (ownerId: number, target: string) => {
      get(ownerId, target);
      record = null;
    }),
  };

  Object.assign(services, { subscriptions });

  return { ...base, agent, other, session, context, headers, subscriptions };
}

test('subscription CRUD uses the live bot owner and supports enable, disable and reload', async () => {
  const { app, headers, agent, subscriptions } = await fixture();
  const input = { scriptPath: '/trusted/watch.mjs', config: { nested: [null, true, 1, 'text'] } };
  const created = await app.inject({ method: 'POST', url, headers, payload: input });

  expect(created.statusCode).toBe(201);
  expect(created.json()).toEqual({ subscription: { id, agent_id: agent.id, ...input } });
  expect(subscriptions.create).toHaveBeenCalledWith(agent.id, input);
  expect((await app.inject({ url, headers })).json()).toMatchObject({ subscriptions: [{ id }] });
  expect((await app.inject({ url: `${url}/${id}`, headers })).json()).toMatchObject({
    subscription: { id },
  });

  for (const payload of [
    { enabled: false },
    { enabled: true },
    {},
    { config: null },
    { scriptPath: '/trusted/new.mjs' },
  ]) {
    const response = await app.inject({ method: 'PATCH', url: `${url}/${id}`, headers, payload });

    expect(response.statusCode).toBe(200);
    expect(subscriptions.update).toHaveBeenLastCalledWith(agent.id, id, payload);
  }

  expect((await app.inject({ method: 'DELETE', url: `${url}/${id}`, headers })).statusCode).toBe(
    204,
  );
  expect(subscriptions.delete).toHaveBeenCalledWith(agent.id, id);
  expect((await app.inject({ url, headers })).json()).toEqual({ subscriptions: [] });
});

test('subscription authentication rejects missing, standalone, forged, stale and revoked scopes', async () => {
  const { app, services, headers, context, session, subscriptions } = await fixture();

  expect(
    (
      await app.inject({
        method: 'POST',
        url,
        payload: '{broken',
        headers: { 'content-type': 'application/json' },
      })
    ).statusCode,
  ).toBe(401);
  expect(
    (await app.inject({ url, headers: { ...headers, 'x-matato-pi-session': 'forged' } }))
      .statusCode,
  ).toBe(403);
  const standalone = services.bridge.issue('', null, 'standalone');

  expect(
    (await app.inject({ url, headers: { authorization: `Bearer ${standalone}` } })).statusCode,
  ).toBe(403);
  const peer = vi.spyOn(services.sessions, 'peerContext');

  peer.mockReturnValue({ ...context, agent_id: 9999 });
  expect((await app.inject({ url, headers })).statusCode).toBe(403);
  peer.mockReturnValue({ ...context, generation: 'stale' });
  expect((await app.inject({ url, headers })).statusCode).toBe(403);
  peer.mockReturnValueOnce(context);
  expect(
    (
      await app.inject({
        method: 'POST',
        url,
        headers,
        payload: { scriptPath: '/trusted/watch.mjs', config: {} },
      })
    ).statusCode,
  ).toBe(403);
  expect(subscriptions.create).not.toHaveBeenCalled();
  services.bridge.revoke(session.id);
  expect((await app.inject({ url, headers })).statusCode).toBe(401);
  expect(subscriptions.list).not.toHaveBeenCalled();
});

test('subscriptions never accept another owner or cross-owner record operations', async () => {
  const { app, services, headers, agent, other, subscriptions, context } = await fixture();
  const input = { scriptPath: '/trusted/watch.mjs', config: {} };

  await subscriptions.create(other.id, input);
  expect((await app.inject({ url, headers })).json()).toEqual({ subscriptions: [] });

  for (const method of ['GET', 'PATCH', 'DELETE'] as const) {
    const response = await app.inject({
      method,
      url: `${url}/${id}`,
      headers,
      ...(method === 'PATCH' ? { payload: {} } : {}),
    });

    expect(response.statusCode).toBe(404);
  }

  expect(subscriptions.get).toHaveBeenCalledWith(agent.id, id);
  expect(subscriptions.get(other.id, id)).toMatchObject({ agent_id: other.id });
  const nullToken = services.bridge.issue('no-bot', null, 'generation');

  vi.spyOn(services.sessions, 'peerContext').mockReturnValue({
    ...context,
    agent_id: null,
    generation: 'generation',
  });
  expect(
    (
      await app.inject({
        url,
        headers: { authorization: `Bearer ${nullToken}`, 'x-matato-pi-session': 'no-bot' },
      })
    ).statusCode,
  ).toBe(403);
});

test.each([
  'x'.repeat(16_383),
  Array.from({ length: 22 }).reduce<JsonValue>((value) => [value], null),
])(
  'invalid config %# returns actionable 422 responses through the real service',
  async (config) => {
    const { app, services, root } = await apiFixture();
    const agent = services.agents.create({ name: 'Config validation' });
    const session = await services.sessions.createForAgent(agent.id);
    const context = services.sessions.peerContext(session.id);
    const token = services.bridge.issue(session.id, agent.id, context.generation);
    const headers = { authorization: `Bearer ${token}`, 'x-matato-pi-session': session.id };
    const scriptPath = join(root, 'workspace', 'valid.mjs');
    writeFileSync(scriptPath, 'export async function run() {}');
    const record = await services.subscriptions.create(agent.id, { scriptPath, config: null });

    for (const method of ['POST', 'PATCH'] as const) {
      const response = await app.inject({
        method,
        url: method === 'POST' ? url : `${url}/${record.id}`,
        headers,
        payload: { scriptPath, config },
      });
      expect(response.statusCode).toBe(422);
      expect(response.json()).toMatchObject({ errors: { config: [expect.any(String)] } });
    }
    expect(services.subscriptions.get(agent.id, record.id)?.config).toBeNull();
  },
);

test.each(['POST', 'PATCH'] as const)(
  '%s script author mistakes return sanitized 422 errors without replacing the saved subscription',
  async (method) => {
    const { app, services, root } = await apiFixture();
    const agent = services.agents.create({ name: 'Script validation' });
    const session = await services.sessions.createForAgent(agent.id);
    const context = services.sessions.peerContext(session.id);
    const token = services.bridge.issue(session.id, agent.id, context.generation);
    const headers = { authorization: `Bearer ${token}`, 'x-matato-pi-session': session.id };
    const workspace = join(root, 'workspace');
    const scriptPath = join(workspace, 'valid.mjs');
    writeFileSync(scriptPath, 'export async function run() {}');
    writeFileSync(join(workspace, 'wrong.js'), '');
    writeFileSync(join(root, 'private.mjs'), 'export async function run() {}');
    writeFileSync(join(workspace, 'imports.mjs'), 'import "./private.mjs";');
    symlinkSync(join(root, 'private.mjs'), join(workspace, 'escape.mjs'));
    const record = await services.subscriptions.create(agent.id, { scriptPath, config: null });

    for (const invalidPath of [
      'missing.mjs',
      'wrong.js',
      '../private.mjs',
      'escape.mjs',
      'imports.mjs',
    ]) {
      const response = await app.inject({
        method,
        url: method === 'POST' ? url : `${url}/${record.id}`,
        headers,
        payload: { scriptPath: invalidPath, config: null },
      });
      expect(response.statusCode).toBe(422);
      expect(response.json()).toEqual({ errors: { scriptPath: [expect.any(String)] } });
      expect(response.body).not.toContain(root);
      expect(response.body).not.toContain('private.mjs');
    }
    rmSync(scriptPath);
    const reload = await app.inject({
      method: 'PATCH',
      url: `${url}/${record.id}`,
      headers,
      payload: {},
    });
    expect(reload.statusCode).toBe(422);
    expect(reload.json()).toEqual({ errors: { scriptPath: [expect.any(String)] } });
    expect(services.subscriptions.get(agent.id, record.id)).toEqual(record);
    expect(services.subscriptions.list(agent.id)).toHaveLength(1);
  },
);

test('managed artifact storage failures stay sanitized API 500 errors', async () => {
  const { app, services, root } = await apiFixture();
  const agent = services.agents.create({ name: 'Storage failure' });
  const session = await services.sessions.createForAgent(agent.id);
  const context = services.sessions.peerContext(session.id);
  const token = services.bridge.issue(session.id, agent.id, context.generation);
  const headers = { authorization: `Bearer ${token}`, 'x-matato-pi-session': session.id };
  const scriptPath = join(root, 'workspace', 'valid.mjs');
  writeFileSync(scriptPath, 'export async function run() {}');
  writeFileSync(join(root, 'subscriptionArtifacts'), 'not a directory');

  const response = await app.inject({
    method: 'POST',
    url,
    headers,
    payload: { scriptPath, config: null },
  });
  expect(response.statusCode).toBe(500);
  expect(response.json()).toEqual({ error: 'Operation failed' });
  expect(services.subscriptions.list(agent.id)).toEqual([]);
});

test('strict subscription schemas reject forged fields, coercions, malformed IDs and queries', async () => {
  const { app, headers, subscriptions } = await fixture();
  const input = { scriptPath: '/trusted/watch.mjs', config: {} };

  for (const payload of [
    null,
    [],
    {},
    { scriptPath: input.scriptPath },
    { ...input, ownerId: 2 },
    { ...input, agent_id: 2 },
    { ...input, route: {} },
    { ...input, enabled: 'true' },
    { ...input, enabled: null },
    { ...input, scriptPath: 1 },
    { ...input, scriptPath: '' },
  ]) {
    expect(
      (
        await app.inject({
          method: 'POST',
          url,
          payload: JSON.stringify(payload),
          headers: { ...headers, 'content-type': 'application/json' },
        })
      ).statusCode,
    ).toBe(422);
  }

  for (const payload of [
    { ownerId: 2 },
    { id },
    { enabled: 'false' },
    { config: {}, extra: true },
  ]) {
    expect(
      (await app.inject({ method: 'PATCH', url: `${url}/${id}`, headers, payload })).statusCode,
    ).toBe(422);
  }

  for (const path of [`${url}/not-a-uuid`, `${url}?ownerId=2`, `${url}/${id}?agent_id=2`])
    expect((await app.inject({ url: path, headers })).statusCode).toBe(422);

  expect(subscriptions.create).not.toHaveBeenCalled();
  expect(subscriptions.update).not.toHaveBeenCalled();
});
