import { expect, onTestFinished, test, vi } from 'vitest';

import { api } from '../src/ui/api.ts';
import { apiFixture } from './apiFixture.ts';

const names = [
  '\ud800',
  '\ud801',
  '\udc00',
  '\ufffd',
  'prefix\ud800',
  'prefix\ud801',
  'prefix\ufffd',
  '\\ud800',
  'UPPER /?#% name ',
  ' ',
  '../token',
  '.',
  '..',
  '__proto__',
  '%2E',
  '%2F',
  'a\\b',
  'a\u0000b',
  'name\n',
  'é',
  'e\u0301',
  'name',
  'NAME',
  ' name',
  'name ',
  '🔐'.repeat(255),
  'e\u0301'.repeat(255),
];

test('UI client saves exact arbitrary names over live HTTP and the bot retrieves each exact value', async () => {
  const { app, services } = await apiFixture();
  const agent = services.agents.create({ name: 'Name reader' });
  const session = await services.sessions.createForAgent(agent.id);
  const context = services.sessions.peerContext(session.id);
  const token = services.bridge.issue(session.id, agent.id, context.generation);
  const originalFetch = globalThis.fetch;

  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();

  if (!address || typeof address === 'string') throw new Error('Missing TCP address');

  vi.stubGlobal('fetch', (input: string, init?: RequestInit) =>
    originalFetch(new URL(input, `http://127.0.0.1:${address.port}`), init),
  );
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });

  for (const [index, key] of names.entries()) {
    const value = `synthetic-value-${index}`;

    await api.putSecret(key, value);
    expect(services.settings.fetchSecret(key)).toBe(value);
    const response = await app.inject({
      method: 'POST',
      url: '/api/internal/secrets/get',
      headers: { authorization: `Bearer ${token}`, 'x-matato-pi-session': session.id },
      payload: { key },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ key, value });
    expect((await api.secrets()).secrets.some((secret) => secret.key === key)).toBe(true);
    expect(JSON.stringify(await api.secrets())).not.toContain(value);
    await expect(api.putSecret(key, 'accidental-replacement')).rejects.toMatchObject({
      status: 412,
    });
    expect(services.settings.fetchSecret(key)).toBe(value);
    await api.putSecret(key, 'explicit-replacement', true);
    expect(services.settings.fetchSecret(key)).toBe('explicit-replacement');
  }

  expect((await api.secrets()).secrets).toHaveLength(names.length);

  for (const key of (await api.secrets()).secrets.map((secret) => secret.key)) {
    await api.deleteSecret(key);
    const response = await app.inject({
      method: 'POST',
      url: '/api/internal/secrets/get',
      headers: { authorization: `Bearer ${token}`, 'x-matato-pi-session': session.id },
      payload: { key },
    });

    expect(response.statusCode).toBe(404);
    expect(services.settings.listSecrets().some((secret) => secret.key === key)).toBe(false);
  }

  expect((await api.secrets()).secrets).toEqual([]);
});

test('UI writes reject invalid names, forged values and fields without storing anything', async () => {
  const { app, services } = await apiFixture();

  for (const key of ['x'.repeat(256), '🔐'.repeat(256), 'e\u0301'.repeat(256)]) {
    const response = await app.inject({
      method: 'PUT',
      url: `/api/ui/secrets/${encodeURIComponent(key)}`,
      payload: { value: 'synthetic' },
    });

    expect(response.statusCode).toBe(422);
  }

  for (const payload of [
    {},
    { value: null },
    { value: true },
    { value: 1 },
    { value: 'synthetic', key: 'forged' },
    { value: 'synthetic', exactKey: null },
    { value: 'synthetic', exactKey: 1 },
  ]) {
    const response = await app.inject({ method: 'PUT', url: '/api/ui/secrets/name', payload });

    expect(response.statusCode).toBe(422);
  }

  const empty = await app.inject({
    method: 'PUT',
    url: '/api/ui/secrets/_?key=',
    payload: { value: 'synthetic' },
  });

  expect(empty.statusCode).toBe(422);
  expect(services.settings.listSecrets()).toEqual([]);
});
