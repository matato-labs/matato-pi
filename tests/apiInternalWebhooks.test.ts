import { createHash } from 'node:crypto';

import type { HTTPMethods } from 'fastify';
import { expect, onTestFinished, test, vi } from 'vitest';

import { createTool, rotateTool } from '../pi-package/extensions/webhooks.ts';
import { createWebhooksRepository } from '../src/storage/webhooksRepository.ts';
import { apiFixture } from './apiFixture.ts';

const url = '/api/internal/webhooks';
const input = { name: 'Deployments', instructions: 'Review the deployment.', enabled: true };
type Created = {
  webhook: { id: string; agent_id: number; session_id: string };
  token: string;
  event_path: string;
};

async function fixture() {
  const f = await apiFixture({ autoStart: false });
  const bot = f.services.agents.create({ name: 'Owner' });
  const session = await f.services.sessions.createForAgent(bot.id);
  const context = f.services.sessions.peerContext(session.id);
  const token = f.services.bridge.issue(session.id, bot.id, context.generation);
  const headers = { authorization: `Bearer ${token}`, 'x-matato-pi-session': session.id };

  return { ...f, bot, session, context, token, headers };
}

function operations(id: string) {
  return [
    { method: 'GET', url },
    { method: 'POST', url, payload: input },
    { method: 'PATCH', url: `${url}/${id}`, payload: { enabled: false } },
    { method: 'POST', url: `${url}/${id}/rotate`, payload: {} },
    { method: 'DELETE', url: `${url}/${id}` },
  ] satisfies Array<{ method: HTTPMethods; url: string; payload?: object }>;
}

test('live Pi tools create an owned hashed capability, accept events and revoke tokens on rotation', async () => {
  const { app, services, database, bot, session, token } = await fixture();
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP address');

  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  vi.stubEnv('PORT', String(address.port));
  vi.stubEnv('MATATO_PI_BRIDGE_TOKEN', token);
  vi.stubEnv('MATATO_PI_SESSION_ID', session.id);
  vi.stubEnv('MATATO_PI_AGENT_ID', '999999');

  const result = await createTool.execute('create', {
    name: input.name,
    instructions: input.instructions,
  });
  const created = JSON.parse(result.content[0].text) as Created;
  expect(created.webhook).toMatchObject({
    agent_id: bot.id,
    session_id: session.id,
    enabled: true,
  });
  expect(created.event_path).toBe(`/api/webhooks/${created.webhook.id}/events`);
  expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  const repository = createWebhooksRepository(database);
  expect(repository.get(created.webhook.id)?.token_hash).toBe(
    createHash('sha256').update(created.token).digest('hex'),
  );
  expect(JSON.stringify(services.webhooks.list())).not.toContain(created.token);
  expect(JSON.stringify(services.webhooks.list())).not.toContain('token_hash');

  const event = (bearer: string, eventId: string) =>
    app.inject({
      method: 'POST',
      url: created.event_path,
      headers: { authorization: `Bearer ${bearer}` },
      payload: { event_id: eventId, payload: { release: 'ready' } },
    });
  const accepted = await event(created.token, 'before');
  expect(accepted.statusCode).toBe(202);
  expect(accepted.headers['cache-control']).toBe('no-store');
  expect(services.sessions.getTurn(accepted.json<{ turn_id: string }>().turn_id)).toMatchObject({
    session_id: session.id,
    source_kind: 'webhook',
    status: 'queued',
  });

  const rotation = await rotateTool.execute('rotate', { id: created.webhook.id });
  const rotated = JSON.parse(rotation.content[0].text) as Created;
  expect(rotated.event_path).toBe(created.event_path);
  expect(rotated.token).not.toBe(created.token);
  expect((await event(created.token, 'revoked')).statusCode).toBe(401);
  expect((await event(rotated.token, 'after')).statusCode).toBe(202);
});

test.each(['foreign', 'missing'])(
  'list isolates bots; %s IDs cannot be updated, rotated or deleted',
  async (kind) => {
    const { app, services, bot, headers } = await fixture();
    const own = services.webhooks.create(bot.id, input);
    const other = services.agents.create({ name: 'Other' });
    const foreign = services.webhooks.create(other.id, { ...input, name: 'Private other hook' });
    const before = services.webhooks.list();
    const list = await app.inject({ url, headers });
    expect(list.statusCode).toBe(200);
    expect(list.headers['cache-control']).toBe('no-store');
    expect(list.json()).toEqual({
      webhooks: [{ ...own.webhook, event_path: `/api/webhooks/${own.webhook.id}/events` }],
    });
    expect(list.body).not.toContain(foreign.webhook.id);
    expect(list.body).not.toContain(own.token);

    const id = kind === 'foreign' ? foreign.webhook.id : 'missing';
    for (const operation of operations(id).slice(2)) {
      const response = await app.inject({ ...operation, headers });
      expect(response.statusCode).toBe(404);
      expect(response.body).not.toContain(foreign.webhook.name);
    }
    expect(services.webhooks.list()).toEqual(before);
    expect(() => services.webhooks.authenticate(foreign.webhook.id, foreign.token)).not.toThrow();
  },
);

test('owned update preserves omitted fields, rotate is no-store, delete revokes ingress', async () => {
  const { app, services, bot, headers } = await fixture();
  const created = await app.inject({ method: 'POST', url, headers, payload: input });
  expect(created.statusCode).toBe(201);
  expect(created.headers['cache-control']).toBe('no-store');
  const { webhook, token } = created.json<Created>();
  expect(webhook.agent_id).toBe(bot.id);
  const patched = await app.inject({
    method: 'PATCH',
    url: `${url}/${webhook.id}`,
    headers,
    payload: { name: 'New' },
  });
  expect(patched.statusCode).toBe(200);
  expect(patched.json()).toEqual({
    webhook: {
      ...services.webhooks.list()[0],
      name: 'New',
      instructions: input.instructions,
      enabled: true,
    },
  });
  expect(patched.body).not.toContain(token);
  const rotated = await app.inject({
    method: 'POST',
    url: `${url}/${webhook.id}/rotate`,
    headers,
    payload: {},
  });
  expect(rotated.statusCode).toBe(200);
  expect(rotated.headers['cache-control']).toBe('no-store');
  const deleted = await app.inject({ method: 'DELETE', url: `${url}/${webhook.id}`, headers });
  expect(deleted.statusCode).toBe(204);
  expect(services.webhooks.list()).toEqual([]);
  expect(() => services.webhooks.authenticate(webhook.id, rotated.json<Created>().token)).toThrow(
    'unauthorized',
  );
});

test.each(['agent_id', 'session_id', 'token_hash', 'token'] as const)(
  'forged %s is rejected without a mutation',
  async (field) => {
    const { app, services, bot, headers } = await fixture();
    const { webhook } = services.webhooks.create(bot.id, input);
    const before = services.webhooks.list();
    const forged = { [field]: field === 'agent_id' ? bot.id + 1 : 'forged' };
    for (const operation of [
      { method: 'POST' as const, url, payload: { ...input, ...forged } },
      { method: 'PATCH' as const, url: `${url}/${webhook.id}`, payload: forged },
      { method: 'POST' as const, url: `${url}/${webhook.id}/rotate`, payload: forged },
      {
        method: 'GET' as const,
        url: `${url}?${new URLSearchParams(Object.entries(forged).map(([key, value]) => [key, String(value)]))}`,
      },
    ]) {
      expect((await app.inject({ ...operation, headers })).statusCode).toBe(422);
    }
    expect(services.webhooks.list()).toEqual(before);
  },
);

test.each([
  ['missing', 401],
  ['forged', 401],
  ['session', 403],
  ['missingSession', 403],
  ['stale', 403],
  ['wrongOwner', 403],
  ['standalone', 403],
  ['unassigned', 403],
  ['archived', 422],
  ['deleted', 403],
  ['revoked', 401],
  ['stopped', 403],
] as const)(
  'all management routes reject %s credentials before mutation',
  async (state, status) => {
    const { app, services, bot, session, context, headers } = await fixture();
    const { webhook, token } = services.webhooks.create(bot.id, input);
    const auth = { ...headers };
    const invalidate = {
      missing: () => {
        auth.authorization = '';
      },
      forged: () => {
        auth.authorization = 'Bearer forged';
      },
      session: () => {
        auth['x-matato-pi-session'] = 'forged';
      },
      missingSession: () => {
        auth['x-matato-pi-session'] = '';
      },
      stale: () => services.bridge.updateGeneration(session.id, 'stale'),
      wrongOwner: () => {
        auth.authorization = `Bearer ${services.bridge.issue(session.id, bot.id + 1, context.generation)}`;
      },
      standalone: () => {
        auth.authorization = `Bearer ${services.bridge.issue('', null, 'standalone')}`;
      },
      unassigned: () => {
        auth.authorization = `Bearer ${services.bridge.issue(session.id, null, context.generation)}`;
        vi.spyOn(services.sessions, 'peerContext').mockReturnValue({ ...context, agent_id: null });
      },
      archived: () => services.agents.archive(bot.id),
      deleted: () => services.deleteAgent(bot.id),
      revoked: () => services.bridge.revoke(session.id),
      stopped: () => services.sessions.stop(session.id),
    };
    await invalidate[state]();
    const before = services.webhooks.list();

    for (const operation of operations(webhook.id)) {
      const response = await app.inject({ ...operation, headers: auth });
      expect(response.statusCode, `${operation.method} ${operation.url}`).toBe(status);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.body).not.toContain(token);
    }
    expect(services.webhooks.list()).toEqual(before);
  },
);
