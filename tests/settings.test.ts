import { expect, test } from 'vitest';

import {
  createSettingsService,
  DomainError,
  ValidationError,
  type SecretStorePort,
} from '../src/domain/settings/index.ts';
import { createSettingsRepository } from '../src/storage/settingsRepository.ts';
import { storageFixture } from './storageFixtures.ts';
import { createSecretStoreFixture } from './secretStoreFixture.ts';

function fixture(secretStore: SecretStorePort = createSecretStoreFixture()) {
  const storage = storageFixture();

  return {
    ...storage,
    settings: createSettingsService({ repository: createSettingsRepository(storage), secretStore }),
  };
}

test('persists singleton defaults, validation and explicit overrides without configuration pollution', () => {
  const { settings, sqlite } = fixture();

  expect(settings.get()).toMatchObject({ id: 1, model: null, thinking_level: 'off' });

  settings.update({ model: ' example/model ', thinking_level: 'high' });

  expect(settings.resolve()).toEqual({ model: 'example/model', thinking_level: 'high' });
  expect(settings.resolve({ model: null, thinking_level: null })).toEqual(settings.resolve());
  expect(settings.resolve({ model: 'other', thinking_level: 'off' })).toEqual({
    model: 'other',
    thinking_level: 'off',
  });
  expect(() => settings.update({ thinking_level: 'invented' })).toThrow(ValidationError);
  expect(() => settings.update({ model: 'x'.repeat(241) })).toThrow(ValidationError);
  expect(settings.get().thinking_level).toBe('high');
  expect(settings.update({ model: '  ' }).model).toBeNull();
  expect(sqlite.prepare('SELECT * FROM configuration').all()).toEqual([]);
});

test('secrets stay native/write-only, retain metadata insertion date and delete idempotently', () => {
  const { settings, sqlite } = fixture();

  settings.putSecret({ key: 'service.apiKey', value: 'private-value' });

  expect(settings.fetchSecret('service.apiKey')).toBe('private-value');

  const stored = sqlite
    .prepare<[], { key: string; inserted_at: string }>('SELECT * FROM secret_metadata')
    .get()!;

  expect(Object.keys(stored).sort()).toEqual(['inserted_at', 'key', 'updated_at']);
  expect(JSON.stringify(sqlite.prepare('SELECT * FROM secret_metadata').all())).not.toContain(
    'private-value',
  );
  expect(Object.keys(settings.listSecrets()[0]).sort()).toEqual(['key', 'updated_at']);
  expect(() => settings.putSecret({ key: 'service.apiKey', value: '' })).toThrow(DomainError);
  expect(settings.fetchSecret('service.apiKey')).toBe('private-value');

  settings.putSecret({ key: 'service.apiKey', value: 'replacement' });

  expect(settings.fetchSecret('service.apiKey')).toBe('replacement');
  expect(sqlite.prepare('SELECT inserted_at FROM secret_metadata').get()).toEqual({
    inserted_at: stored.inserted_at,
  });
  expect(settings.listSecrets()).toHaveLength(1);

  settings.deleteSecret('service.apiKey');
  settings.deleteSecret('service.apiKey');

  expect(() => settings.fetchSecret('service.apiKey')).toThrow('not_found');
});

test('failed native overwrite preserves the previous value and metadata', () => {
  const secretStore = createSecretStoreFixture();
  const { settings } = fixture(secretStore);

  settings.putSecret({ key: 'token', value: 'original' });
  const metadata = settings.listSecrets();
  secretStore.set = () => {
    throw new DomainError('unavailable');
  };

  expect(() => settings.putSecret({ key: 'token', value: 'replacement' })).toThrow('unavailable');
  expect(settings.fetchSecret('token')).toBe('original');
  expect(settings.listSecrets()).toEqual(metadata);
});

test('metadata write failure retains the native value and a repeated save repairs the index', () => {
  const secretStore = createSecretStoreFixture();
  const { settings, sqlite } = fixture(secretStore);
  sqlite.exec(
    "CREATE TRIGGER fail_index BEFORE INSERT ON secret_metadata BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END",
  );
  expect(() => settings.putSecret({ key: 'token', value: 'synthetic value' })).toThrow();
  expect(secretStore.get('token')).toBe('synthetic value');
  expect(settings.listSecrets()).toEqual([]);
  sqlite.exec('DROP TRIGGER fail_index');
  settings.putSecret({ key: 'token', value: 'synthetic value' });
  expect(settings.listSecrets().map((row) => row.key)).toEqual(['token']);
});

test('metadata delete failure leaves only a stale name and repeated deletion repairs the index', () => {
  const secretStore = createSecretStoreFixture();
  const { settings, sqlite } = fixture(secretStore);
  settings.putSecret({ key: 'token', value: 'synthetic value' });
  sqlite.exec(
    "CREATE TRIGGER fail_index BEFORE DELETE ON secret_metadata BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END",
  );
  expect(() => settings.deleteSecret('token')).toThrow();
  expect(secretStore.get('token')).toBeNull();
  expect(settings.listSecrets().map((row) => row.key)).toEqual(['token']);
  sqlite.exec('DROP TRIGGER fail_index');
  settings.deleteSecret('token');
  expect(settings.listSecrets()).toEqual([]);
});

test('secret validation retains whitespace and grapheme boundaries', () => {
  const { settings } = fixture();
  const value = 'e\u0301'.repeat(16_384);

  settings.putSecret({ key: 'token', value });

  expect(settings.fetchSecret('token')).toBe(value);
  for (const invalid of [' \n\t ', value + 'x']) {
    expect(() => settings.putSecret({ key: 'token', value: invalid })).toThrow('invalid_secret');
    expect(settings.fetchSecret('token')).toBe(value);
  }
});

test('failed native deletion preserves metadata and never reads the secret', () => {
  const secretStore = createSecretStoreFixture();
  const { settings } = fixture(secretStore);

  settings.putSecret({ key: 'token', value: ' secret\n秘密 🔐 ' });

  expect(settings.fetchSecret('token')).toBe(' secret\n秘密 🔐 ');
  secretStore.get = () => {
    throw new Error('must not read');
  };
  secretStore.delete = () => {
    throw new DomainError('unavailable');
  };

  expect(() => settings.deleteSecret('token')).toThrow('unavailable');
  expect(settings.listSecrets().map((row) => row.key)).toEqual(['token']);
});

test.each(['', 'x'.repeat(256), '🔐'.repeat(256), 'e\u0301'.repeat(256)])(
  'rejects invalid secret key %s',
  (key) => {
    const { settings } = fixture();

    expect(() => settings.putSecret({ key, value: 'secret' })).toThrow('invalid_secret');
    expect(settings.listSecrets()).toEqual([]);
  },
);

test.each(['../token', 'UPPER case /?#%', ' ', 'name\n', '🔐'.repeat(255), 'e\u0301'.repeat(255)])(
  'preserves arbitrary secret name %j without normalization',
  (key) => {
    const { settings } = fixture();

    settings.putSecret({ key, value: 'synthetic' });

    expect(settings.fetchSecret(key)).toBe('synthetic');
    expect(settings.listSecrets()[0]?.key).toBe(key);
    expect(() => settings.fetchSecret(key + ' ')).toThrow('not_found');
  },
);

test.each([null, 7, true, [], {}])('rejects non-string secret names before storage', (key) => {
  const { settings } = fixture();

  expect(() => Reflect.apply(settings.putSecret, settings, [{ key, value: 'synthetic' }])).toThrow(
    'invalid_secret',
  );
  expect(settings.listSecrets()).toEqual([]);
});

test('unavailable native storage never persists metadata or plaintext', () => {
  const secretStore = createSecretStoreFixture();
  secretStore.configured = () => false;
  secretStore.set = () => {
    throw new DomainError('unavailable');
  };
  const { settings } = fixture(secretStore);

  expect(settings.secretsConfigured()).toBe(false);
  expect(() => settings.putSecret({ key: 'service.token', value: 'secret' })).toThrow(
    'unavailable',
  );
  expect(settings.listSecrets()).toEqual([]);
});
