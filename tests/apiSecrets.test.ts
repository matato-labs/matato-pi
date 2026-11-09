import { request as httpRequest } from 'node:http';

import { expect, onTestFinished, test, vi } from 'vitest';

import { getSecretTool } from '../pi-package/extensions/secrets.ts';
import { createSettingsService, DomainError } from '../src/domain/settings/index.ts';
import { createSecretStoreFixture } from './secretStoreFixture.ts';
import { createSettingsRepository } from '../src/storage/settingsRepository.ts';
import { apiFixture } from './apiFixture.ts';

const url = '/api/internal/secrets/get';
const key = 'service.apiKey';
const value = 'PRIVATE';

async function secretFixture() {
  const fixture = await apiFixture();
  const { services } = fixture;
  const agent = services.agents.create({ name: 'Reader' });
  const session = await services.sessions.createForAgent(agent.id);
  const context = services.sessions.peerContext(session.id);
  const token = services.bridge.issue(session.id, agent.id, context.generation);
  const headers = { authorization: `Bearer ${token}`, 'x-matato-pi-session': session.id };

  services.settings.putSecret({ key, value });

  return { ...fixture, agent, session, context, token, headers };
}

test.each([
  [key, '  secret ✓\r\n🔐 e\u0301\n第二行\t\n  '],
  ['a'.repeat(255), '🔐'.repeat(16_384)],
  ['e\u0301'.repeat(255), 'synthetic Unicode boundary'],
  [' UPPER /?#% name ', 'synthetic exact value'],
  ['../token', 'synthetic literal name'],
  [' ', 'synthetic space name'],
])('secret retrieval preserves exact plaintext and limits (case %#)', async (name, plaintext) => {
  const { app, services, headers } = await secretFixture();

  services.settings.putSecret({ key: name, value: plaintext });

  const response = await app.inject({ method: 'POST', url, headers, payload: { key: name } });

  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ key: name, value: plaintext });
  expect(response.headers['cache-control']).toBe('no-store');

  const other = services.agents.create({ name: 'Another reader' });
  const session = await services.sessions.createForAgent(other.id);
  const context = services.sessions.peerContext(session.id);
  const token = services.bridge.issue(session.id, other.id, context.generation);
  const second = await app.inject({
    method: 'POST',
    url,
    headers: { authorization: `Bearer ${token}`, 'x-matato-pi-session': session.id },
    payload: { key: name },
  });

  expect(second.statusCode).toBe(200);
  expect(second.json()).toEqual({ key: name, value: plaintext });
});

test('getSecret reads the vault through the live API and fails after credential revocation', async () => {
  const { app, services, session, token } = await secretFixture();
  const plaintext = '  synthetic secret ✓\n"quoted"\\end  ';

  services.settings.putSecret({ key, value: plaintext });
  await app.listen({ port: 0, host: '127.0.0.1' });

  const address = app.server.address();

  if (!address || typeof address === 'string') throw new Error('Expected a TCP address');

  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  vi.stubEnv('PORT', String(address.port));
  vi.stubEnv('MATATO_PI_SESSION_ID', session.id);
  vi.stubEnv('MATATO_PI_BRIDGE_TOKEN', token);

  const result = await getSecretTool.execute('live-secret-read', { key });

  expect(result).toEqual({
    content: [{ type: 'text', text: JSON.stringify({ key, value: plaintext }) }],
    details: undefined,
  });

  services.bridge.revoke(session.id);

  await expect(getSecretTool.execute('revoked-secret-read', { key })).rejects.toThrow(
    'Secret API request failed. No retry was made.',
  );
});

test('secret retrieval rejects missing or malformed auth before decryption', async () => {
  const { app, services } = await secretFixture();
  const fetchSecret = vi.spyOn(services.settings, 'fetchSecret');

  for (const headers of [
    {},
    { authorization: '' },
    { authorization: 'Basic invalid' },
    { authorization: 'Bearer ' },
    { authorization: 'Bearer forged' },
  ]) {
    const response = await app.inject({ method: 'POST', url, headers, payload: { key } });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: 'unauthorized' });
    expect(response.headers['cache-control']).toBe('no-store');
  }

  expect(fetchSecret).not.toHaveBeenCalled();
});

test('secret retrieval rejects standalone credentials and invalid session ownership', async () => {
  const { app, services, agent, session, context, headers } = await secretFixture();
  const fetchSecret = vi.spyOn(services.settings, 'fetchSecret');
  const other = services.agents.create({ name: 'Other' });
  const wrongOwner = services.bridge.issue(session.id, other.id, context.generation);
  const standalone = services.bridge.issue('', null, 'standalone');
  const missing = services.bridge.issue('missing', agent.id, context.generation);

  for (const auth of [
    { authorization: `Bearer ${standalone}`, 'x-matato-pi-session': session.id },
    { authorization: `Bearer ${missing}`, 'x-matato-pi-session': 'missing' },
    { authorization: `Bearer ${wrongOwner}`, 'x-matato-pi-session': session.id },
  ]) {
    const response = await app.inject({ method: 'POST', url, headers: auth, payload: { key } });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: 'Source session does not match bridge credential' });
  }

  const token = services.bridge.issue(session.id, agent.id, context.generation);

  for (const auth of [
    { authorization: `Bearer ${token}` },
    { ...headers, authorization: `Bearer ${token}`, 'x-matato-pi-session': 'wrong' },
  ]) {
    const response = await app.inject({ method: 'POST', url, headers: auth, payload: { key } });

    expect(response.statusCode).toBe(403);
  }

  expect(fetchSecret).not.toHaveBeenCalled();
});

test('secret retrieval rejects matching credentials for unassigned sessions', async () => {
  const { app, services, session, context } = await secretFixture();
  const token = services.bridge.issue(session.id, null, context.generation);
  const fetchSecret = vi.spyOn(services.settings, 'fetchSecret');

  vi.spyOn(services.sessions, 'peerContext').mockReturnValue({ ...context, agent_id: null });

  const response = await app.inject({
    method: 'POST',
    url,
    headers: { authorization: `Bearer ${token}`, 'x-matato-pi-session': session.id },
    payload: { key },
  });

  expect(response.statusCode).toBe(403);
  expect(response.json()).toEqual({ error: 'Bot profile required' });
  expect(fetchSecret).not.toHaveBeenCalled();
});

test.each([
  ['inactive', 422],
  ['stale', 403],
  ['revoked', 401],
  ['stopped', 403],
] as const)(
  'secret retrieval rejects a %s source without reading the store',
  async (state, status) => {
    const { app, services, agent, session, headers } = await secretFixture();
    const fetchSecret = vi.spyOn(services.settings, 'fetchSecret');

    if (state === 'inactive') services.agents.archive(agent.id);
    else if (state === 'stale') services.bridge.updateGeneration(session.id, 'stale');
    else if (state === 'revoked') services.bridge.revoke(session.id);
    else await services.sessions.stop(session.id);

    const response = await app.inject({ method: 'POST', url, headers, payload: { key } });

    expect(response.statusCode).toBe(status);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).not.toContain(value);
    expect(fetchSecret).not.toHaveBeenCalled();
  },
);

test('secret retrieval returns a safe error for a missing secret', async () => {
  const { app, headers } = await secretFixture();
  const response = await app.inject({ method: 'POST', url, headers, payload: { key: 'missing' } });

  expect(response.statusCode).toBe(404);
  expect(response.json()).toEqual({ error: 'Resource not found' });
  expect(response.headers['cache-control']).toBe('no-store');
});

test.each(['not_configured', 'unavailable'] as const)(
  'secret retrieval fails closed when the native store is %s',
  async (code) => {
    const { app, services, database, headers } = await secretFixture();

    services.settings = createSettingsService({
      repository: createSettingsRepository(database),
      secretStore: {
        ...createSecretStoreFixture(),
        configured: () => code !== 'not_configured',
        get: () => {
          throw new DomainError(code);
        },
      },
    });

    const reportError = vi.spyOn(services.diagnostics, 'reportError');
    const response = await app.inject({ method: 'POST', url, headers, payload: { key } });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual({
      error: code === 'not_configured' ? 'Secret storage is not configured' : 'Service unavailable',
    });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(reportError).not.toHaveBeenCalled();
  },
);

test('secret retrieval rejects invalid keys, forged fields and query overrides', async () => {
  const { app, services, headers } = await secretFixture();
  const fetchSecret = vi.spyOn(services.settings, 'fetchSecret');
  const payloads = [
    {},
    { key: null },
    { key: 1 },
    { key: true },
    { key: [key] },
    { key: { name: key } },
    ...['', 'a'.repeat(256), '🔐'.repeat(256), 'e\u0301'.repeat(256)].map((key) => ({ key })),
    ...['agent_id', 'session_id', 'generation', 'sender_id', 'value', 'grant'].map((field) => ({
      key,
      [field]: 'forged',
    })),
    [key],
    null,
    1,
    false,
    'not an object',
  ];

  for (const payload of payloads) {
    const response = await app.inject({
      method: 'POST',
      url,
      headers: { ...headers, 'content-type': 'application/json' },
      payload: JSON.stringify(payload),
    });

    expect(response.statusCode).toBe(422);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).not.toContain(value);
  }

  for (const query of ['key=missing', 'agent_id=1', 'session_id=forged', 'forged=true']) {
    const response = await app.inject({
      method: 'POST',
      url: `${url}?${query}`,
      headers,
      payload: { key },
    });

    expect(response.statusCode).toBe(422);
    expect(response.headers['cache-control']).toBe('no-store');
  }

  expect(fetchSecret).not.toHaveBeenCalled();
});

test('UI secret reads still expose only metadata after internal plaintext retrieval', async () => {
  const { app, services, headers } = await secretFixture();

  expect((await app.inject({ method: 'POST', url, headers, payload: { key } })).json()).toEqual({
    key,
    value,
  });

  const fetchSecret = vi.spyOn(services.settings, 'fetchSecret');
  const metadata = await app.inject('/api/ui/secrets');
  const settings = await app.inject('/api/ui/settings');
  const direct = await app.inject(`/api/ui/secrets/${key}`);

  expect(metadata.statusCode).toBe(200);
  expect(metadata.json()).toEqual({
    configured: true,
    secrets: [{ key, updated_at: expect.any(String) }],
  });
  expect(settings.statusCode).toBe(200);
  expect(direct.statusCode).toBe(404);
  expect([metadata.body, settings.body, direct.body].join('')).not.toContain(value);
  expect(fetchSecret).not.toHaveBeenCalled();
});

test.each([
  ['revoked', 401],
  ['stale', 403],
  ['stopped', 403],
  ['inactive', 422],
] as const)(
  'secret retrieval revalidates a %s source after a slow body upload',
  async (state, status) => {
    const { app, services, agent, session, headers } = await secretFixture();
    const peerContext = vi.spyOn(services.sessions, 'peerContext');
    const fetchSecret = vi.spyOn(services.settings, 'fetchSecret');

    await app.listen({ port: 0, host: '127.0.0.1' });

    const address = app.server.address();

    if (!address || typeof address === 'string') throw new Error('Expected a TCP address');

    const body = JSON.stringify({ key });
    const request = httpRequest({
      host: '127.0.0.1',
      port: address.port,
      path: url,
      method: 'POST',
      headers: {
        ...headers,
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
      },
    });
    const response = new Promise<{
      statusCode: number | undefined;
      cacheControl: string | undefined;
      body: string;
    }>((resolve, reject) => {
      request.on('error', reject);
      request.on('response', (reply) => {
        const chunks: Array<string> = [];

        reply.setEncoding('utf8');
        reply.on('data', (chunk: string) => chunks.push(chunk));
        reply.on('error', reject);
        reply.on('end', () =>
          resolve({
            statusCode: reply.statusCode,
            cacheControl: reply.headers['cache-control'],
            body: chunks.join(''),
          }),
        );
      });
    });

    onTestFinished(() => {
      request.destroy();
    });
    request.write(body.slice(0, 10));
    await vi.waitFor(() => expect(peerContext).toHaveBeenCalledOnce());
    expect(peerContext.mock.results[0]?.type).toBe('return');
    expect(fetchSecret).not.toHaveBeenCalled();

    if (state === 'revoked') services.bridge.revoke(session.id);
    else if (state === 'stale') services.bridge.updateGeneration(session.id, 'stale');
    else if (state === 'inactive') services.agents.archive(agent.id);
    else await services.sessions.stop(session.id);

    request.end(body.slice(10));

    const result = await response;

    expect(result.statusCode).toBe(status);
    expect(result.cacheControl).toBe('no-store');
    expect(JSON.parse(result.body)).toEqual({
      error:
        state === 'revoked'
          ? 'unauthorized'
          : state === 'inactive'
            ? 'Agent is archived or missing'
            : 'Source session does not match bridge credential',
    });
    expect(fetchSecret).not.toHaveBeenCalled();
  },
);
