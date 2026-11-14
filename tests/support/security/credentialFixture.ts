import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { vi } from 'vitest';

import { createPi } from '../../../src/pi/index.ts';
import { startApplication } from '../../../src/server/bootstrap.ts';
import { createBridge } from '../../../src/server/security.ts';
import { createNativeSecretStore } from '../../../src/storage/nativeSecrets.ts';
import { createEnvironment } from '../environment.ts';
import { createMockPi } from '../pi/mockPi.ts';

export async function credentialFixture() {
  const root = mkdtempSync(join(tmpdir(), 'matato-bridge-'));
  const data = join(root, 'data');
  const ui = join(root, 'ui');
  mkdirSync(data);
  mkdirSync(ui);
  writeFileSync(join(ui, 'index.html'), '<!doctype html><title>Bridge test</title>');
  const mock = createMockPi(root);
  const environment = createEnvironment(root, mock.path);
  let bridge = createBridge();
  let token = '';
  const values = new Map<string, string>();
  const nativeRead = vi.fn((key: string) => values.get(key) ?? null);
  const secretStore = createNativeSecretStore({
    dataDir: data,
    entryFactory: (service, account) => {
      const key = JSON.stringify([service, account]);
      return {
        getPassword: () => nativeRead(key),
        setPassword: (value) => {
          values.set(key, value);
        },
        deleteCredential: () => values.delete(key),
      };
    },
  });
  let url = '';
  const pi = createPi({
    workingDirectory: data,
    environment,
    baseUrl: () => url,
    bridge: {
      issue: (...args) => {
        token = bridge.issue(...args);
        return token;
      },
      revoke: (...args) => bridge.revoke(...args),
      updateGeneration: (...args) => bridge.updateGeneration(...args),
    },
  });
  try {
    const backend = await startApplication({
      port: 0,
      dataDirectory: data,
      uiDirectory: ui,
      startWorkers: false,
      pi,
      secretStore,
    });
    url = backend.url;
    bridge = backend.services.bridge;
    return {
      ...backend,
      nativeRead,
      get token() {
        return token;
      },
      logs: () =>
        readdirSync(root, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile() && entry.name.endsWith('.log'))
          .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'))
          .join('\n'),
      async close() {
        await backend.close();
        if (mock.runningPids().length) throw new Error('Bridge test worker did not stop');
        rmSync(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await pi.close();
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}
