import { expect, test } from 'vitest';

import {
  createSettingsService,
  DomainError,
  ValidationError,
  type EncryptionPort,
} from '../src/domain/settings/index.ts';
import { createEncryption, decodeEncryptionKey } from '../src/storage/encryption.ts';
import { createSettingsRepository } from '../src/storage/settingsRepository.ts';
import { storageFixture } from './storageFixtures.ts';

function fixture(encryption: EncryptionPort = createEncryption(Buffer.alloc(32, 7))) {
  const storage = storageFixture();

  return {
    ...storage,
    settings: createSettingsService({ repository: createSettingsRepository(storage), encryption }),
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

test('secrets remain encrypted/write-only, replace atomically, retain insertion date and delete idempotently', () => {
  const { settings, sqlite } = fixture();

  settings.putSecret({ key: 'service.apiKey', value: 'private-value' });

  expect(settings.fetchSecret('service.apiKey')).toBe('private-value');

  const stored = sqlite
    .prepare<[], { ciphertext: Buffer; inserted_at: string }>('SELECT * FROM secrets')
    .get()!;

  expect(stored.ciphertext.toString()).not.toContain('private-value');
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

test('unconfigured encryption never persists plaintext', () => {
  const { settings } = fixture(createEncryption(null));

  expect(settings.secretsConfigured()).toBe(false);
  expect(() => settings.putSecret({ key: 'service.token', value: 'secret' })).toThrow(
    'not_configured',
  );
  expect(settings.listSecrets()).toEqual([]);
});

test('ciphertext fails closed after renaming, corruption or changing/removing encryption key', () => {
  const { settings, sqlite } = fixture();

  settings.putSecret({ key: 'service.first', value: 'first-value' });

  const ciphertext = sqlite
    .prepare<[], { ciphertext: Buffer }>('SELECT ciphertext FROM secrets')
    .get()!.ciphertext;

  expect(() => createEncryption(null).decrypt('service.first', ciphertext)).toThrow('unavailable');
  expect(() => createEncryption(Buffer.alloc(32, 8)).decrypt('service.first', ciphertext)).toThrow(
    'unavailable',
  );

  sqlite.exec("UPDATE secrets SET key = 'service.other'");

  expect(() => settings.fetchSecret('service.other')).toThrow('unavailable');

  sqlite.exec("UPDATE secrets SET key = 'service.first', ciphertext = x'1234'");

  expect(() => settings.fetchSecret('service.first')).toThrow('unavailable');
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
