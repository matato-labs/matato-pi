import { expect, test } from 'vitest';

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('keyring pins native optional binaries for every desktop release target', () => {
  const require = createRequire(import.meta.url);
  const manifest = JSON.parse(
    readFileSync(require.resolve('@napi-rs/keyring/package.json'), 'utf8'),
  ) as {
    version: string;
    optionalDependencies: Record<string, string>;
  };
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')) as {
    packages: Record<string, { version: string; optional?: boolean }>;
  };
  for (const target of [
    'linux-x64-gnu',
    'linux-arm64-gnu',
    'darwin-x64',
    'darwin-arm64',
    'win32-x64-msvc',
  ]) {
    const name = `@napi-rs/keyring-${target}`;
    expect(manifest.optionalDependencies[name]).toBe(manifest.version);
    expect(lock.packages[`node_modules/${name}`]).toMatchObject({
      version: manifest.version,
      optional: true,
    });
  }
});

// An invalid private bus prevents this contract check from contacting the user's keyring.
test.skipIf(process.platform !== 'linux')(
  'native keyring loads and both entry APIs fail closed without Secret Service',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'keyring-packaging-'));

    try {
      const result = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import assert from 'node:assert/strict';
          import { Entry, AsyncEntry } from '@napi-rs/keyring';
          for (const Constructor of [Entry, AsyncEntry]) {
            assert.equal(typeof Constructor.prototype.getPassword, 'function');
            assert.equal(typeof Constructor.prototype.setPassword, 'function');
            assert.equal(typeof Constructor.prototype.getSecret, 'function');
            assert.equal(typeof Constructor.prototype.setSecret, 'function');
            assert.equal(typeof Constructor.prototype.deleteCredential, 'function');
            assert.throws(() => new Constructor('matato-pi-packaging-check', 'synthetic', {
              linux: { store: 'secret-service' },
            }));
          }
          console.log('native keyring loaded; both constructors reject unavailable Secret Service');`,
        ],
        {
          encoding: 'utf8',
          timeout: 10_000,
          env: {
            PATH: process.env.PATH,
            HOME: root,
            XDG_CONFIG_HOME: root,
            XDG_DATA_HOME: root,
            XDG_CACHE_HOME: root,
            XDG_RUNTIME_DIR: root,
            DBUS_SESSION_BUS_ADDRESS: `unix:path=${join(root, 'missing-bus')}`,
            DBUS_SYSTEM_BUS_ADDRESS: `unix:path=${join(root, 'missing-system-bus')}`,
          },
        },
      );

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('both constructors reject unavailable Secret Service');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
