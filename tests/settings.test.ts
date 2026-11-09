import { expect, test } from 'vitest';

import {
  createSettingsService,
  DomainError,
  ValidationError,
  type SecretStorePort,
} from '../src/domain/settings/index.ts';
import { createEncryption, decodeEncryptionKey } from '../src/storage/encryption.ts';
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
    .prepare<[], { ciphertext: Buffer | null; inserted_at: string }>('SELECT * FROM secrets')
    .get()!;

  expect(stored.ciphertext).toBeNull();
  expect(JSON.stringify(sqlite.prepare('SELECT * FROM secrets').all())).not.toContain(
    'private-value',
  );
  expect(Object.keys(settings.listSecrets()[0]).sort()).toEqual(['key', 'updated_at']);
  expect(() => settings.putSecret({ key: 'service.apiKey', value: '' })).toThrow(DomainError);
  expect(settings.fetchSecret('service.apiKey')).toBe('private-value');

  settings.putSecret({ key: 'service.apiKey', value: 'replacement' });

  expect(settings.fetchSecret('service.apiKey')).toBe('replacement');
  expect(sqlite.prepare('SELECT inserted_at FROM secrets').get()).toEqual({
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
    "CREATE TRIGGER fail_index BEFORE INSERT ON secrets BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END",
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
    "CREATE TRIGGER fail_index BEFORE DELETE ON secrets BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END",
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

test('legacy ciphertext fails closed after renaming, corruption or changing/removing encryption key', () => {
  const encryption = createEncryption(Buffer.alloc(32, 7));
  const ciphertext = encryption.encrypt('service.first', 'first-value');

  expect(() => createEncryption(null).decrypt('service.first', ciphertext)).toThrow('unavailable');
  expect(() => createEncryption(Buffer.alloc(32, 8)).decrypt('service.first', ciphertext)).toThrow(
    'unavailable',
  );
  expect(() => encryption.decrypt('service.other', ciphertext)).toThrow('unavailable');
  expect(() => encryption.decrypt('service.first', Buffer.from('1234'))).toThrow('unavailable');
});

test.each(['', 'secret ✓\n🔐', 'x'.repeat(16_384)])(
  'roundtrips versioned AES-256-GCM secrets (case %#)',
  (value) => {
    const encryption = createEncryption(Buffer.alloc(32, 7));

    expect(encryption.configured()).toBe(true);

    const encrypted = Buffer.from(encryption.encrypt('service.token', value)).toString();
    const repeated = Buffer.from(encryption.encrypt('service.token', value)).toString();

    expect(encrypted).toMatch(/^v1\.[A-Za-z0-9_-]+$/);

    const bytes = Buffer.from(encrypted.slice(3), 'base64url');

    expect(bytes.length).toBe(28 + Buffer.byteLength(value));
    expect(bytes.subarray(0, 12)).not.toEqual(
      Buffer.from(repeated.slice(3), 'base64url').subarray(0, 12),
    );
    expect(encryption.decrypt('service.token', Buffer.from(encrypted))).toBe(value);
  },
);

test.each([0, 12, 28])('rejects tampering with nonce, tag or ciphertext at byte %i', (offset) => {
  const encryption = createEncryption(Buffer.alloc(32, 7));
  const token = Buffer.from(encryption.encrypt('service.token', 'secret ✓')).toString();
  const bytes = Buffer.from(token.slice(3), 'base64url');

  bytes[offset] ^= 1;

  expect(() =>
    encryption.decrypt('service.token', Buffer.from(`v1.${bytes.toString('base64url')}`)),
  ).toThrow(new DomainError('unavailable'));
});

test.each([
  '',
  'v2.AAAA',
  'v1.',
  'v1.A',
  'v1.AAAA',
  'v1.!!!!',
  `v1.${'A'.repeat(38)}=`,
  `v1.${'A'.repeat(37)}B`,
])('rejects malformed or unsupported envelopes: %s', (token) => {
  expect(() =>
    createEncryption(Buffer.alloc(32, 7)).decrypt('service.token', Buffer.from(token)),
  ).toThrow(new DomainError('unavailable'));
});

test('rejects old XChaCha and wrapped AES-GCM envelopes without fallback', () => {
  const encryption = createEncryption(Buffer.alloc(32, 7));
  // Generated and verified with baseline Plug.Crypto using a 32-byte key of repeated 0x07.
  const xcp = 'XCP.Z0mlekFh8xZnvnfzuOOg2JZ0W5qyCSp2i3XIi2iLrbC0EHD8vDRomY-iGQh4U6bGgZJkRpy52zhE';
  const aes =
    'QTEyOEdDTQ.PZY_L9es3bNx7bJzt32jg5zZpFB54FcNATo4B-OM4MQKCgoKCgoKCgoKCgo.CQkJCQkJCQkJCQkJ.Mrm-q0_d2AUNllDeKfcJKwNcJ9Pi.k1k6y2RfDcrjchQRLhVTvg';

  for (const token of [xcp, aes]) {
    expect(() => encryption.decrypt('service.token', Buffer.from(token))).toThrow(
      new DomainError('unavailable'),
    );
  }
});

test('validates encryption keys without leaking malformed key material', () => {
  const key = Buffer.alloc(32, 7);

  expect(decodeEncryptionKey(key.toString('base64'))).toEqual(key);

  for (const size of [0, 16, 24, 31, 33]) {
    expect(() => createEncryption(Buffer.alloc(size))).toThrow(
      'MATATO_PI_SECRETS_KEY must be a base64-encoded 32-byte key',
    );
  }
  for (const value of [
    '',
    'not base64!',
    Buffer.from('short').toString('base64'),
    Buffer.alloc(33).toString('base64'),
  ]) {
    expect(() => decodeEncryptionKey(value)).toThrow(
      'MATATO_PI_SECRETS_KEY must be a base64-encoded 32-byte key',
    );
  }
});
