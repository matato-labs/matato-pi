import { test } from '../../support/channels/fixtures.ts';
import { createConversation } from '../../support/fixtures.ts';
import { failKeyring, keyringAccesses, keyringContents } from '../../support/security/keyring.ts';
import {
  configureSecretReader,
  expectRedactedSurfaces,
  listSecrets,
  readFromPi,
  secretRequest,
} from '../../support/security/secrets.ts';

// channelBed replaces only external endpoints, including the OS keyring; the native
// secret adapter, services, SQLite, HTTP server, and Pi subprocess remain real.
test.concurrent(
  'secret creation refuses accidental replacement and retains explicit changes across restarts',
  { timeout: 30_000 },
  async ({ channelBed: bed, expect }) => {
    // Given a new secret and a bot that reads it through its real bridge credentials.
    const key = 'Travel API';
    const original = 'testsecret-lifecycle-original';
    const replacement = ' testsecret-lifecycle-replacement 🔐 ';
    const path = `/api/ui/secrets/${encodeURIComponent(key)}`;
    configureSecretReader(bed, [key]);
    const { session } = await createConversation(bed);
    const created = await bed.request(path, {
      method: 'PUT',
      headers: { 'If-None-Match': '*' },
      json: { value: original },
    });

    expect(created.status).toBe(204);
    expect(await created.text()).toBe('');
    const metadata = await listSecrets(bed);
    expect(metadata).toEqual({
      configured: true,
      secrets: [{ key, updated_at: expect.any(String) }],
    });
    expect(JSON.stringify(metadata)).not.toContain(original);
    expect(await readFromPi(bed, session.id, expect)).toMatchObject([
      { status: 200, body: { key, value: original } },
    ]);

    // When a caller saves the same name without confirming replacement.
    const refused = await bed.request(path, {
      method: 'PUT',
      headers: { 'If-None-Match': '*' },
      json: { value: replacement },
    });

    // Then refusal preserves the original keyring value, not just its metadata.
    expect(refused.status).toBe(412);
    expect(await refused.json()).toEqual({
      error: 'Secret already exists. Confirm replacement before saving.',
    });
    expect(await listSecrets(bed)).toEqual(metadata);
    expect(await readFromPi(bed, session.id, expect)).toMatchObject([
      { status: 200, body: { key, value: original } },
    ]);

    // When replacement is explicit and the backend restarts.
    const replaced = await bed.request(path, { method: 'PUT', json: { value: replacement } });
    expect(replaced.status).toBe(204);
    expect(await readFromPi(bed, session.id, expect)).toMatchObject([
      { status: 200, body: { key, value: replacement } },
    ]);
    await expectRedactedSurfaces(bed, session.id, [original, replacement], expect);
    await bed.restart();

    // Then the replacement remains exact, including its whitespace and Unicode.
    expect((await listSecrets(bed)).secrets).toEqual([{ key, updated_at: expect.any(String) }]);
    expect(await readFromPi(bed, session.id, expect)).toMatchObject([
      { status: 200, body: { key, value: replacement } },
    ]);

    // When the secret is deleted and the backend restarts again.
    expect((await bed.request(path, { method: 'DELETE' })).status).toBe(204);
    await bed.restart();

    // Then both durable metadata and authenticated value access report its removal.
    expect(await listSecrets(bed)).toEqual({ configured: true, secrets: [] });
    expect(await readFromPi(bed, session.id, expect)).toMatchObject([
      { status: 404, body: { error: 'Resource not found' } },
    ]);
  },
);

test.concurrent(
  'exact Unicode, slash, and dot-only names remain distinct through API, Pi, and restart',
  { timeout: 20_000 },
  async ({ channelBed: bed, expect }) => {
    // Given names that path normalization or Unicode normalization could corrupt.
    const names = ['é', 'e\u0301', '🔐', 'UPPER /?#% name ', '../token', '.', '..', '%2F'];
    const values = names.map((_key, index) => `testsecret-exact-name-${index}`);
    configureSecretReader(bed, names);
    const { session } = await createConversation(bed);

    // When query keys and exactKey bodies address the same placeholder route.
    for (const [index, key] of names.entries()) {
      const query = index % 2 === 0;
      const response = await bed.request(
        `/api/ui/secrets/path-decoy?key=${encodeURIComponent(query ? key : 'query-decoy')}`,
        {
          method: 'PUT',
          headers: { 'If-None-Match': '*' },
          json: query ? { value: values[index]! } : { exactKey: key, value: values[index]! },
        },
      );
      expect(response.status).toBe(204);
    }

    // Then exactKey takes precedence over query and path; canonically equivalent names differ.
    const metadata = await listSecrets(bed);
    expect(metadata.configured).toBe(true);
    expect(metadata.secrets).toHaveLength(names.length);
    expect(metadata.secrets).toEqual(
      expect.arrayContaining(names.map((key) => ({ key, updated_at: expect.any(String) }))),
    );
    for (const value of values) expect(JSON.stringify(metadata)).not.toContain(value);
    expect(await readFromPi(bed, session.id, expect, names.length)).toMatchObject(
      names.map((key, index) => ({ status: 200, body: { key, value: values[index] } })),
    );

    await expectRedactedSurfaces(bed, session.id, values, expect);

    // When the real backend and Pi subprocess restart.
    await bed.restart();

    // Then every exact name still resolves to its own value.
    expect(await readFromPi(bed, session.id, expect, names.length)).toMatchObject(
      names.map((key, index) => ({ status: 200, body: { key, value: values[index] } })),
    );

    // When deletion uses both exactKey bodies and key queries, including both dot-only names.
    for (const [index, key] of names.entries()) {
      const query = index % 2 !== 0;
      const response = await bed.request(
        `/api/ui/secrets/path-decoy?key=${encodeURIComponent(query ? key : 'query-decoy')}`,
        { method: 'DELETE', ...(query ? {} : { json: { exactKey: key } }) },
      );
      expect(response.status).toBe(204);
    }

    // Then no normalized alias or placeholder survives, and Pi cannot read removed values.
    expect(await listSecrets(bed)).toEqual({ configured: true, secrets: [] });
    expect(await readFromPi(bed, session.id, expect, names.length)).toMatchObject(
      names.map(() => ({ status: 404, body: { error: 'Resource not found' } })),
    );
  },
);

test.concurrent('only an authenticated matching Pi session reads values; public surfaces remain redacted', async ({
  channelBed: bed,
  expect,
}) => {
  // Given a stored value and two real bot-owned conversations.
  const key = 'Bridge access';
  const value = 'testsecret-authenticated-value-never-public';
  const { session } = await createConversation(bed);
  const { session: other } = await createConversation(bed, { name: 'Other bot' });
  expect(
    (
      await bed.request('/api/ui/secrets/_', {
        method: 'PUT',
        json: { exactKey: key, value },
      })
    ).status,
  ).toBe(204);
  const requests = [
    secretRequest(key),
    secretRequest('missing-secret'),
    secretRequest(key, { 'x-matato-pi-session': other.id }),
    secretRequest(key, { 'x-matato-pi-session': '' }),
    secretRequest(key, { authorization: 'Bearer forged-test-token' }),
    secretRequest(key, { authorization: '' }),
  ];
  bed.pi.configure({ turns: [{ requests, text: 'Secret access checks complete.' }] });

  // When Pi uses real credentials, then overrides only the session or authorization header.
  const before = keyringAccesses(bed).filter((access) => access.operation === 'get').length;
  const results = await readFromPi(bed, session.id, expect, requests.length);
  expect(keyringAccesses(bed).filter((access) => access.operation === 'get')).toHaveLength(
    before + 2,
  );

  // Then only the matching live session gets plaintext; refused requests return safe errors.
  expect(results).toMatchObject([
    { status: 200, body: { key, value } },
    { status: 404, body: { error: 'Resource not found' } },
    { status: 403, body: { error: 'Source session does not match bridge credential' } },
    { status: 403, body: { error: 'Source session does not match bridge credential' } },
    { status: 401, body: { error: 'unauthorized' } },
    { status: 401, body: { error: 'unauthorized' } },
  ]);
  const unauthenticated = await bed.request('/api/internal/secrets/get', {
    method: 'POST',
    json: { key },
  });
  expect(unauthenticated.status).toBe(401);
  expect(await unauthenticated.json()).toEqual({ error: 'unauthorized' });
  expect(keyringAccesses(bed).filter((access) => access.operation === 'get')).toHaveLength(
    before + 2,
  );

  // Then metadata, diagnostics, transcripts, and backend logs contain no test values or tokens.
  await expectRedactedSurfaces(bed, session.id, [value, 'forged-test-token'], expect);
});

test.concurrent(
  'native keyring failures return static errors without fallback, mutation, or leaked exceptions',
  { timeout: 20_000 },
  async ({ channelBed: bed, expect }) => {
    // Given a readable native value and durable metadata before the OS store fails.
    const key = 'Unavailable keyring';
    const value = 'testsecret-keyring-original';
    const replacement = 'testsecret-keyring-rejected';
    const sensitiveError = `${value} /private/keyring/unlock-details`;
    const path = `/api/ui/secrets/${encodeURIComponent(key)}`;
    configureSecretReader(bed, [key]);
    const { session } = await createConversation(bed);
    expect((await bed.request(path, { method: 'PUT', json: { value } })).status).toBe(204);
    expect(await readFromPi(bed, session.id, expect)).toMatchObject([
      { status: 200, body: { key, value } },
    ]);
    const metadata = await listSecrets(bed);
    const contents = keyringContents(bed);

    // When the availability read fails, metadata stays usable without reading a value.
    failKeyring(bed, 'probe', sensitiveError);
    const beforeProbe = keyringAccesses(bed).length;
    const listing = await bed.request('/api/ui/secrets');
    expect(listing.status).toBe(200);
    expect(await listing.json()).toEqual({ ...metadata, configured: false });
    expect(keyringAccesses(bed).slice(beforeProbe)).toEqual([
      { operation: 'probe', store: 'secret-service' },
    ]);

    // When actual get/set/delete calls fail, each returns only the same static safe error.
    failKeyring(bed, 'get', sensitiveError);
    const beforeGet = keyringAccesses(bed).length;
    const [unavailable] = await readFromPi(bed, session.id, expect);
    expect(unavailable).toMatchObject({ status: 422, cacheControl: 'no-store' });
    expect(unavailable.body).toEqual({ error: 'Service unavailable' });
    expect(keyringAccesses(bed).slice(beforeGet)).toEqual([
      { operation: 'get', store: 'secret-service' },
    ]);
    for (const operation of ['set', 'delete'] as const) {
      failKeyring(bed, operation, sensitiveError);
      const before = keyringAccesses(bed).length;
      const response = await bed.request(path, {
        method: operation === 'set' ? 'PUT' : 'DELETE',
        ...(operation === 'set' ? { json: { value: replacement } } : {}),
      });
      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({ error: 'Service unavailable' });
      expect(keyringAccesses(bed).slice(before)).toEqual([{ operation, store: 'secret-service' }]);
      expect(keyringContents(bed)).toBe(contents);
      expect(await listSecrets(bed)).toEqual(metadata);
    }
    await expectRedactedSurfaces(
      bed,
      session.id,
      [value, replacement, '/private/keyring/unlock-details'],
      expect,
    );

    // Then clearing the failure and restarting restores the original, never a fallback value.
    failKeyring(bed);
    await bed.restart();
    expect(await listSecrets(bed)).toEqual(metadata);
    expect(await readFromPi(bed, session.id, expect)).toMatchObject([
      { status: 200, body: { key, value } },
    ]);
  },
);
