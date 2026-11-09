import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';

import type { Entry, EntryOptions } from '@napi-rs/keyring';

import { DomainError, type SecretStorePort } from '../domain/settings/index.ts';

export type NativeEntryFactory = (
  service: string,
  account: string,
  options: EntryOptions,
) => Pick<Entry, 'getPassword' | 'setPassword' | 'deleteCredential'>;

const require = createRequire(import.meta.url);

const nativeEntry: NativeEntryFactory = (service, account, options) => {
  const { Entry } = require('@napi-rs/keyring') as typeof import('@napi-rs/keyring');

  return new Entry(service, account, options);
};

function unavailable(): DomainError {
  return new DomainError(
    'unavailable',
    'Native secret storage is unavailable. Unlock your OS credential store. On Linux, start a persistent Secret Service and a session D-Bus, then retry.',
  );
}

/**
 * Store actual secret values in the OS credential store, isolated by canonical data directory.
 * The directory must already exist. Native modules and credentials are accessed only on use.
 * @param options - Application data directory and optional synthetic entry factory for tests.
 * @returns Synchronous native secret operations with sanitized failures.
 */
export function createNativeSecretStore({
  dataDir,
  entryFactory = nativeEntry,
}: {
  dataDir: string;
  entryFactory?: NativeEntryFactory;
}): SecretStorePort {
  const namespace = `matato-pi:${createHash('sha256').update(realpathSync(dataDir)).digest('hex')}`;
  // Pin the persistent backend; never silently use Linux's volatile kernel keyring.
  const options: EntryOptions = { linux: { store: 'secret-service' } };

  function entry(key: string) {
    // Hash exact UTF-16 names so OS case folding and attribute limits cannot change their identity.
    const account = createHash('sha256').update(key, 'utf16le').digest('hex');
    return entryFactory(namespace, account, options);
  }

  return {
    configured() {
      try {
        // A separate service prevents a probe from colliding with an arbitrary secret name.
        entryFactory(`${namespace}:availability`, 'probe', options).getPassword();

        return true;
      } catch {
        return false;
      }
    },

    get(key) {
      try {
        return entry(key).getPassword();
      } catch {
        throw unavailable();
      }
    },

    set(key, value) {
      try {
        entry(key).setPassword(value);
      } catch {
        throw unavailable();
      }
    },

    delete(key) {
      try {
        entry(key).deleteCredential();
      } catch {
        throw unavailable();
      }
    },
  };
}
