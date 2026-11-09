import { createHash } from 'node:crypto';
import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, vi } from 'vitest';

import { DomainError } from '../src/domain/settings/index.ts';
import { createNativeSecretStore, type NativeEntryFactory } from '../src/storage/nativeSecrets.ts';
import { temporaryDirectory } from './storageFixtures.ts';

function nativeFixture() {
  const values = new Map<string, string>();
  const entryFactory = vi.fn<NativeEntryFactory>((service, account) => {
    const id = JSON.stringify([service, account]);

    return {
      getPassword: () => values.get(id) ?? null,
      setPassword: (value) => {
        values.set(id, value);
      },
      deleteCredential: () => values.delete(id),
    };
  });

  return { values, entryFactory };
}

test('native adapter preserves exact names and multiline Unicode values with persistent Linux storage', () => {
  const dataDir = temporaryDirectory();
  const { values, entryFactory } = nativeFixture();
  const store = createNativeSecretStore({ dataDir, entryFactory });
  const key = ' name /?#%\n🔐e\u0301 ';
  const value = ' secret\n秘密 🔐\n ';

  expect(entryFactory).not.toHaveBeenCalled();
  expect(store.configured()).toBe(true);
  expect(values.size).toBe(0);
  expect(store.get(key)).toBeNull();

  store.set(key, value);

  expect(store.get(key)).toBe(value);
  expect(store.get(key.trim())).toBeNull();
  expect(store.get(key.normalize('NFC'))).toBeNull();

  const service = `matato-pi:${createHash('sha256').update(dataDir).digest('hex')}`;

  const account = createHash('sha256').update(key, 'utf16le').digest('hex');
  expect(entryFactory).toHaveBeenCalledWith(service, account, {
    linux: { store: 'secret-service' },
  });
  expect(
    entryFactory.mock.calls.every(([, , options]) => options.linux?.store === 'secret-service'),
  ).toBe(true);

  store.delete(key);
  store.delete(key);

  expect(store.get(key)).toBeNull();
});

test('native account encoding preserves case, Unicode forms, NUL, and exact UTF-16 names', () => {
  const { entryFactory } = nativeFixture();
  const dataDir = temporaryDirectory();
  const store = createNativeSecretStore({ dataDir, entryFactory });
  const names = ['Token', 'token', 'é', 'e\u0301', 'name\0', 'name', '\ud800', '\ud801'];
  names.forEach((name, index) => store.set(name, `synthetic-${index}`));
  const restarted = createNativeSecretStore({ dataDir, entryFactory });
  expect(names.map(store.get)).toEqual(names.map((_, index) => `synthetic-${index}`));
  expect(names.map(restarted.get)).toEqual(names.map((_, index) => `synthetic-${index}`));
  expect(entryFactory.mock.calls.every(([, account]) => /^[a-f0-9]{64}$/.test(account))).toBe(true);
});

test('availability probes never read or change a user secret named probe', () => {
  const { entryFactory, values } = nativeFixture();
  const store = createNativeSecretStore({ dataDir: temporaryDirectory(), entryFactory });

  store.set('probe', 'user-value');
  entryFactory.mockClear();

  expect(store.configured()).toBe(true);
  expect(values.size).toBe(1);
  expect(entryFactory.mock.calls[0]?.[0]).toMatch(/:availability$/);
  expect(store.get('probe')).toBe('user-value');
});

test('canonical data directories share credentials through symlinks but not across directories', () => {
  const root = temporaryDirectory();
  const firstDir = join(root, 'first');
  const secondDir = join(root, 'second');
  const alias = join(root, 'alias');

  mkdirSync(firstDir);
  mkdirSync(secondDir);
  symlinkSync(firstDir, alias, 'dir');

  const { entryFactory } = nativeFixture();
  const first = createNativeSecretStore({ dataDir: firstDir, entryFactory });
  const same = createNativeSecretStore({ dataDir: alias, entryFactory });
  const other = createNativeSecretStore({ dataDir: secondDir, entryFactory });

  first.set('token', 'first-value');
  other.set('token', 'other-value');

  expect(same.get('token')).toBe('first-value');
  expect(other.get('token')).toBe('other-value');

  same.delete('token');

  expect(first.get('token')).toBeNull();
  expect(other.get('token')).toBe('other-value');
});

test.each(['construct', 'get', 'set', 'delete'] as const)(
  'sanitizes native %s failures without fallback',
  (operation) => {
    const dataDir = temporaryDirectory();
    const fail = () => {
      throw new Error('sensitive-value /private/user/config');
    };
    const entryFactory = vi.fn<NativeEntryFactory>(() => {
      if (operation === 'construct') fail();

      return {
        getPassword: operation === 'get' ? fail : () => null,
        setPassword: operation === 'set' ? fail : () => {},
        deleteCredential: operation === 'delete' ? fail : () => false,
      };
    });
    const store = createNativeSecretStore({ dataDir, entryFactory });
    const action = () => {
      if (operation === 'set') store.set('token', 'sensitive-value');
      else if (operation === 'delete') store.delete('token');
      else store.get('token');
    };

    expect(action).toThrow(DomainError);
    expect(action).toThrow(/Unlock your OS credential store/);
    expect(action).toThrow(/persistent Secret Service/);
    try {
      action();
    } catch (error) {
      expect(error).toMatchObject({ code: 'unavailable' });
      expect(String(error)).not.toContain('sensitive-value');
      expect(String(error)).not.toContain('/private/user/config');
    }
    if (operation === 'construct' || operation === 'get') expect(store.configured()).toBe(false);
    expect(
      entryFactory.mock.calls.every(([, , options]) => options.linux?.store === 'secret-service'),
    ).toBe(true);
  },
);
