import type { SecretStorePort } from '../src/domain/settings/index.ts';

/** Create an isolated synthetic store; reuse the instance to simulate application restarts. */
export function createSecretStoreFixture(): SecretStorePort {
  const values = new Map<string, string>();

  return {
    configured: () => true,
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      values.set(key, value);
    },
    delete: (key) => {
      values.delete(key);
    },
  };
}
