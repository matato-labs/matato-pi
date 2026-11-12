import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { HTTPMethods } from 'fastify';
import { expect, onTestFinished, test } from 'vitest';

import { startApplication } from '../src/server/bootstrap.ts';
import type { WebhookSecret } from '../src/shared/apiTypes.ts';
import { createSecretStoreFixture } from './secretStoreFixture.ts';

const externalOrigin = 'https://webhooks.example:8443';
const externalHost = new URL(externalOrigin).host;
const jsonHeaders = { 'content-type': 'application/json' };
const eventBody = JSON.stringify({ payload: { deployment: 'ready' } });

async function fixture(external = true) {
  const root = mkdtempSync(join(tmpdir(), 'webhooksProtection-'));
  writeFileSync(join(root, 'index.html'), '<div id="root"></div>');
  let close = async () => {};

  onTestFinished(async () => {
    try {
      await close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  const app = await startApplication({
    port: 0,
    externalOrigin: external ? externalOrigin : undefined,
    dataDirectory: root,
    sessionDirectory: join(root, 'sessions'),
    uiDirectory: root,
    startWorkers: false,
    telemetryEndpoint: '',
    secretStore: createSecretStoreFixture(),
    pi: {
      close: async () => {},
      discoverModels: async () => [],
      start: () => {
        throw new Error('Protection tests must not start Pi');
      },
    },
  });
  close = app.close;
  const agent = app.services.agents.create({ name: 'Ingress security bot' });
  const created = app.services.webhooks.create(agent.id, {
    name: 'Deployments',
    instructions: 'Owner-only instructions',
    enabled: true,
  });

  function request(
    path: string,
    init: {
      method?: HTTPMethods;
      headers?: Record<string, string | undefined>;
      body?: string;
    } = {},
  ) {
    return app.server.inject({
      url: path,
      method: init.method ?? 'GET',
      headers: { host: externalHost, ...init.headers },
      payload: init.body,
    });
  }

  return {
    ...app,
    ...created,
    agent,
    request,
    eventPath: `/api/webhooks/${created.webhook.id}/events`,
    managementPath: `/api/ui/webhooks/${created.webhook.id}`,
  };
}

test('real bootstrap admits bearer ingress and keeps the owner UI usable on loopback', async () => {
  const { request, eventPath, token, services, webhook, url } = await fixture();
  const response = await request(eventPath, {
    method: 'POST',
    headers: { ...jsonHeaders, authorization: `Bearer ${token}` },
    body: eventBody,
  });

  expect(response.statusCode).toBe(202);
  const receipt = response.json() as { turn_id: string; session_id: string };
  expect(services.sessions.getTurn(receipt.turn_id)).toMatchObject({
    session_id: webhook.session_id,
    source_kind: 'webhook',
    status: 'queued',
  });
  const local = await fetch(`${url}/api/ui/webhooks`, { headers: { origin: url } });
  expect(local.status).toBe(200);
  expect(await local.text()).not.toContain(token);
});

test.each([
  { host: 'attacker.example', 'x-forwarded-host': externalHost },
  { host: 'webhooks.example:8444' },
  { host: '127.0.0.1:1' },
  { origin: 'https://attacker.example', 'x-forwarded-proto': 'https' },
  { origin: 'null' },
  { origin: externalOrigin, 'sec-fetch-site': 'cross-site' },
])('rejects hostile ingress and every management operation: %j', async (headers) => {
  const { request, eventPath, managementPath, token, services, webhook, agent } = await fixture();
  const operations = [
    { path: eventPath, method: 'POST', body: eventBody },
    { path: '/api/ui/webhooks', method: 'GET' },
    {
      path: '/api/ui/webhooks',
      method: 'POST',
      body: JSON.stringify({
        agent_id: agent.id,
        name: 'Forged',
        instructions: 'Forged',
        enabled: true,
      }),
    },
    { path: managementPath, method: 'PATCH', body: JSON.stringify({ instructions: 'Forged' }) },
    { path: `${managementPath}/rotate`, method: 'POST' },
    { path: managementPath, method: 'DELETE' },
  ] satisfies Array<{ path: string; method: HTTPMethods; body?: string }>;

  for (const { path, method, body } of operations) {
    const response = await request(path, {
      method,
      headers: { ...jsonHeaders, authorization: `Bearer ${token}`, ...headers },
      body,
    });
    expect(response.statusCode, `${method} ${path}`).toBe(403);
  }

  expect(services.sessions.turns(webhook.session_id)).toEqual([]);
  expect(services.webhooks.list()).toEqual([webhook]);
  expect(() => services.webhooks.authenticate(webhook.id, token)).not.toThrow();
});

test('external ingress remains disabled unless the exact external origin is configured', async () => {
  const { request, eventPath, token, url } = await fixture(false);
  const localHost = new URL(url).host;

  for (const headers of [{ host: externalHost }, { host: localHost, origin: externalOrigin }]) {
    const response = await request(eventPath, {
      method: 'POST',
      headers: { ...jsonHeaders, authorization: `Bearer ${token}`, ...headers },
      body: eventBody,
    });
    expect(response.statusCode).toBe(403);
  }
});

test('bridge credentials, other capabilities and URL tokens cannot authenticate event ingress', async () => {
  const { request, services, agent, webhook, eventPath, token } = await fixture();
  const bridgeToken = services.bridge.issue(webhook.session_id, agent.id, 'test-generation');
  const other = services.webhooks.create(agent.id, {
    name: 'Other capability',
    instructions: 'Other owner instructions',
    enabled: true,
  });
  const attempts = [
    { path: eventPath, headers: {} },
    { path: eventPath, headers: { authorization: `Bearer ${'x'.repeat(43)}` } },
    { path: eventPath, headers: { authorization: `Bearer ${bridgeToken}` } },
    { path: eventPath, headers: { authorization: `Bearer ${other.token}` } },
    { path: `${eventPath}?token=${token}`, headers: {} },
    { path: eventPath, headers: { 'x-webhook-token': token } },
    { path: eventPath, headers: { authorization: `Basic ${token}` } },
    { path: '/api/webhooks/missing/events', headers: { authorization: `Bearer ${token}` } },
  ];

  for (const { path, headers } of attempts) {
    const response = await request(path, {
      method: 'POST',
      headers: { ...jsonHeaders, ...headers },
      body: '{invalid',
    });
    expect(response.statusCode, path).toBe(401);
    expect(response.headers['www-authenticate']).toBe('Bearer');
  }

  expect(services.sessions.turns(webhook.session_id)).toEqual([]);
  expect(services.sessions.turns(other.webhook.session_id)).toEqual([]);
});

test('webhook capabilities cannot cross into the bridge-authenticated API', async () => {
  const { request, token, services } = await fixture();
  const response = await request('/api/internal/message-destinations', {
    headers: { authorization: `Bearer ${token}` },
  });

  expect(response.statusCode).toBe(401);
  expect(services.bridge.scope(`Bearer ${token}`)).toBeUndefined();
});

test('encoded IDs, query strings and route variants do not bypass event authentication', async () => {
  const { request, server, eventPath, webhook, services, token } = await fixture();
  const variants = [
    eventPath.replace(
      webhook.id,
      `%${webhook.id.charCodeAt(0).toString(16)}${webhook.id.slice(1)}`,
    ),
    `${eventPath}?authorization=Bearer%20${token}`,
    `${eventPath}/`,
    eventPath.replace('/api/', '//api/'),
    eventPath.replace('/events', '/%65vents'),
    eventPath.replace(webhook.id, `${webhook.id}%2F..`),
  ];

  for (const path of variants) {
    const response = await server.inject({
      method: 'POST',
      url: path,
      headers: { host: externalHost, ...jsonHeaders },
      payload: eventBody,
    });
    expect(response.statusCode, path).toBeOneOf([401, 404]);
  }
  for (const method of ['GET', 'HEAD', 'OPTIONS', 'PUT'] as const) {
    const response = await request(eventPath, {
      method,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode, method).toBe(404);
  }
  expect(services.sessions.turns(webhook.session_id)).toEqual([]);
});

test('deployment risk: proxying the whole server publicly exposes private management at externalOrigin without login', async () => {
  // externalOrigin checks Host/Origin, not owner identity; keep management on a private network.
  const { request, eventPath, managementPath, agent, services, url } = await fixture();
  const listing = await new Promise<number>((resolve, reject) => {
    get(`${url}/api/ui/webhooks`, { headers: { host: externalHost } }, (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    }).on('error', reject);
  });
  const created = await request('/api/ui/webhooks', {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({
      agent_id: agent.id,
      name: 'Attacker',
      instructions: 'Attacker',
      enabled: true,
    }),
  });
  const patched = await request(managementPath, {
    method: 'PATCH',
    headers: jsonHeaders,
    body: JSON.stringify({ instructions: 'Attacker-controlled instructions' }),
  });
  const rotated = await request(`${managementPath}/rotate`, { method: 'POST' });
  expect({
    list: listing,
    create: created.statusCode,
    patch: patched.statusCode,
    rotate: rotated.statusCode,
  }).toEqual({ list: 200, create: 201, patch: 200, rotate: 200 });

  const replacement = rotated.json() as WebhookSecret;
  const event = await request(eventPath, {
    method: 'POST',
    headers: { ...jsonHeaders, authorization: `Bearer ${replacement.token}` },
    body: eventBody,
  });

  expect(event.statusCode).toBe(202);
  const receipt = event.json<{ turn_id: string }>();
  expect(services.sessions.getTurn(receipt.turn_id)!.input.message).toContain(
    'Owner instructions:\nAttacker-controlled instructions',
  );

  const deleted = await request(managementPath, { method: 'DELETE' });
  expect(deleted.statusCode).toBe(204);
});
