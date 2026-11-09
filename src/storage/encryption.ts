import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

import { DomainError } from '../domain/settings/index.ts';

// Compatibility for explicit legacy migration; never used as a runtime secret store.
type LegacyEncryption = {
  configured(): boolean;
  encrypt(name: string, value: string): Uint8Array;
  decrypt(name: string, ciphertext: Uint8Array): string;
};

/**
 * Decodes a canonical base64 AES-256 key.
 * @param encoded - Base64 text containing exactly 32 bytes.
 * @returns The decoded key bytes.
 * @throws If the encoding is noncanonical or the key length is invalid.
 */
export function decodeEncryptionKey(encoded: string): Buffer {
  if (!/^(?:[A-Za-z0-9+/]{4}){10}[A-Za-z0-9+/]{3}=$/.test(encoded))
    throw new Error('MATATO_PI_SECRETS_KEY must be a base64-encoded 32-byte key');

  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32 || key.toString('base64') !== encoded)
    throw new Error('MATATO_PI_SECRETS_KEY must be a base64-encoded 32-byte key');

  return key;
}

function decodePart(part: string): Buffer {
  if (!/^[A-Za-z0-9_-]*$/.test(part) || part.length % 4 === 1)
    throw new Error('Invalid encrypted envelope');

  const value = Buffer.from(part, 'base64url');
  if (value.toString('base64url') !== part) throw new Error('Invalid encrypted envelope');

  return value;
}

/**
 * Creates authenticated encryption bound to each secret's name.
 * @param key - A 32-byte AES key, or null to leave encryption unconfigured.
 * @returns Configuration inspection and secret encryption operations.
 * @throws If a supplied key does not contain exactly 32 bytes.
 */
export function createEncryption(key: Uint8Array | null): LegacyEncryption {
  const secret = key === null ? null : Buffer.from(key);
  if (secret !== null && secret.length !== 32)
    throw new Error('MATATO_PI_SECRETS_KEY must be a base64-encoded 32-byte key');

  return {
    /**
     * Reports whether a key was supplied.
     * @returns Whether encryption is configured.
     */
    configured: () => secret !== null,

    /**
     * Encrypts a secret with a fresh nonce and authenticates its name.
     * @param name - Secret name used as authenticated data.
     * @param value - UTF-8 plaintext.
     * @returns A versioned envelope encoded as UTF-8 bytes.
     * @throws {DomainError} If encryption is not configured.
     * @throws If cryptographic operations fail.
     */
    encrypt(name, value) {
      if (!secret) throw new DomainError('not_configured');

      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', secret, nonce, { authTagLength: 16 });
      cipher.setAAD(Buffer.from(JSON.stringify(['matato-pi-secret', name])));

      const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);

      // v1: base64url(nonce[12] || tag[16] || ciphertext).
      return Buffer.from(
        `v1.${Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString('base64url')}`,
      );
    },

    /**
     * Authenticates and decrypts a versioned secret envelope.
     * @param name - Original secret name used as authenticated data.
     * @param encrypted - Envelope bytes returned by encrypt.
     * @returns The UTF-8 plaintext.
     * @throws {DomainError} With unavailable if the key, envelope, or authentication is invalid.
     */
    decrypt(name, encrypted) {
      try {
        if (!secret) throw new DomainError('unavailable');

        const token = Buffer.from(encrypted).toString('utf8');
        if (!token.startsWith('v1.')) throw new Error('Invalid encrypted envelope');

        const bytes = decodePart(token.slice(3));
        if (bytes.length < 28) throw new Error('Invalid encrypted envelope');

        const decipher = createDecipheriv('aes-256-gcm', secret, bytes.subarray(0, 12), {
          authTagLength: 16,
        });
        decipher.setAAD(Buffer.from(JSON.stringify(['matato-pi-secret', name])));
        decipher.setAuthTag(bytes.subarray(12, 28));

        return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString(
          'utf8',
        );
      } catch {
        throw new DomainError('unavailable');
      }
    },
  };
}
