import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { DomainError, type EncryptionPort } from '../domain/settings/index.js';

export function decodeEncryptionKey(encoded: string): Buffer {
  if (!/^(?:[A-Za-z0-9+/]{4}){10}[A-Za-z0-9+/]{3}=$/.test(encoded))
    throw new Error('PI_BOT_SECRETS_KEY must be a base64-encoded 32-byte key');
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32 || key.toString('base64') !== encoded)
    throw new Error('PI_BOT_SECRETS_KEY must be a base64-encoded 32-byte key');
  return key;
}

// Plug.Crypto 2.2.1 derives HChaCha20 from OpenSSL's ChaCha20 block, undoing its final state addition.
function xchacha(key: Buffer, iv: Buffer): { key: Buffer; nonce: Buffer } {
  const initial = Buffer.concat([Buffer.from('expand 32-byte k'), key, iv.subarray(0, 16)]);
  const block = createCipheriv('chacha20', key, iv.subarray(0, 16)).update(Buffer.alloc(64));
  const subkey = Buffer.alloc(32);
  for (const [index, word] of [0, 1, 2, 3, 12, 13, 14, 15].entries()) {
    subkey.writeUInt32LE((block.readUInt32LE(word * 4) - initial.readUInt32LE(word * 4)) >>> 0, index * 4);
  }
  return { key: subkey, nonce: Buffer.concat([Buffer.alloc(4), iv.subarray(16, 24)]) };
}

function decodePart(part: string): Buffer {
  if (!/^[A-Za-z0-9_-]*$/.test(part) || part.length % 4 === 1) throw new Error('Invalid encrypted envelope');
  const value = Buffer.from(part, 'base64url');
  if (value.toString('base64url') !== part) throw new Error('Invalid encrypted envelope');
  return value;
}

function decryptAes(key: Buffer, iv: Buffer, encrypted: { ciphertext: Buffer; tag: Buffer }, aad: Buffer): Buffer {
  const algorithm = key.length === 16 ? 'aes-128-gcm' : key.length === 24 ? 'aes-192-gcm' : 'aes-256-gcm';
  const decipher = createDecipheriv(algorithm, key, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(encrypted.tag);
  return Buffer.concat([decipher.update(encrypted.ciphertext), decipher.final()]);
}

function decryptXcp(token: string, secret: Buffer, aad: Buffer): string {
  const bytes = decodePart(token.slice(4));
  if (bytes.length < 40) throw new Error('Invalid encrypted envelope');
  const derived = xchacha(secret, bytes.subarray(0, 24));
  const decipher = createDecipheriv('chacha20-poly1305', derived.key, derived.nonce, { authTagLength: 16 });
  decipher.setAAD(aad, { plaintextLength: bytes.length - 40 });
  decipher.setAuthTag(bytes.subarray(24, 40));
  return Buffer.concat([decipher.update(bytes.subarray(40)), decipher.final()]).toString('utf8');
}
function unwrapKey(wrapped: Buffer, secret: Buffer): Buffer {
  const size = wrapped.length - 28;
  if (![16, 24, 32].includes(size)) throw new Error('Invalid encrypted envelope');
  return decryptAes(
    secret,
    wrapped.subarray(size + 16),
    { ciphertext: wrapped.subarray(0, size), tag: wrapped.subarray(size, size + 16) },
    Buffer.alloc(0),
  );
}
function decryptLegacy(token: string, secret: Buffer, aad: Buffer): string {
  const parts = token.split('.');
  if (parts.length !== 5 || parts[0] !== 'QTEyOEdDTQ') throw new Error('Invalid encrypted envelope');
  const [wrapped, iv, ciphertext, tag] = parts.slice(1).map(decodePart);
  if (iv.length !== 12 || tag.length !== 16) throw new Error('Invalid encrypted envelope');
  return decryptAes(unwrapKey(wrapped, secret), iv, { ciphertext, tag }, aad).toString('utf8');
}

export function createEncryption(key: Uint8Array | null): EncryptionPort {
  const secret = key === null ? null : Buffer.from(key);
  if (secret !== null && secret.length !== 32)
    throw new Error('PI_BOT_SECRETS_KEY must be a base64-encoded 32-byte key');
  return {
    configured: () => secret !== null,
    encrypt(name, value) {
      if (!secret) throw new DomainError('not_configured');
      const iv = randomBytes(24);
      const derived = xchacha(secret, iv);
      const cipher = createCipheriv('chacha20-poly1305', derived.key, derived.nonce, { authTagLength: 16 });
      cipher.setAAD(Buffer.from(JSON.stringify(['pi-bot-secret', name])), {
        plaintextLength: Buffer.byteLength(value),
      });
      const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.from(`XCP.${Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url')}`);
    },
    decrypt(name, encrypted) {
      try {
        if (!secret) throw new DomainError('unavailable');
        const token = Buffer.from(encrypted).toString('utf8');
        const aad = Buffer.from(JSON.stringify(['pi-bot-secret', name]));
        return token.startsWith('XCP.') ? decryptXcp(token, secret, aad) : decryptLegacy(token, secret, aad);
      } catch {
        throw new DomainError('unavailable');
      }
    },
  };
}
