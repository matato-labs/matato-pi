import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, vi } from 'vitest';

import { createPi } from '../src/pi/index.ts';
import { startApplication } from '../src/server/bootstrap.ts';

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();

  vi.restoreAllMocks();
});

type DiscoveryMode = 'success' | 'error' | 'silent' | 'malformed';

/**
 * Starts an application with controllable Pi model discovery and tree signals.
 * @param mode - Discovery response produced by the fixture process.
 * @param deniedSignal - Signal rejected while the denial control is enabled.
 * @param timeout - Discovery command timeout in milliseconds.
 * @returns The application, process controls, and automatic test cleanup.
 */
export async function discoveryApplication(
  mode: DiscoveryMode,
  deniedSignal: NodeJS.Signals = 'SIGTERM',
  timeout = 1000,
) {
  const directory = mkdtempSync(join(tmpdir(), 'applicationDiscovery'));

  writeFileSync(join(directory, 'index.html'), '<html><body>Fixture UI</body></html>');

  const capture = join(directory, 'discovery.json');
  const requests = join(directory, 'requests.jsonl');

  cleanup.push(async () => rmSync(directory, { recursive: true, force: true }));

  const state = () =>
    JSON.parse(readFileSync(capture, 'utf8')) as { pid: number; args: Array<string> };
  const kill = process.kill.bind(process);
  const control = { denied: true, attempts: 0 };

  vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (existsSync(capture) && pid === -state().pid && signal === deniedSignal) {
      control.attempts++;

      if (control.denied)
        throw Object.assign(new Error('Fixture tree signal denied'), { code: 'EPERM' });
    }

    return kill(pid, signal);
  });

  const pi = createPi({
    executable: process.execPath,
    executableArgs: [resolve('tests/fixtures/piDiscovery.mjs'), mode, capture, requests],
    workingDirectory: directory,
    commandTimeoutMs: timeout,
    shutdownGraceMs: 20,
  });
  const options = {
    dataDirectory: directory,
    sessionDirectory: join(directory, 'sessions'),
    uiDirectory: directory,
    port: 0,
    startWorkers: false,
    telemetryEndpoint: '',
    pi,
  };
  const app = await startApplication(options);

  cleanup.push(async () => {
    control.denied = false;
    await pi.close();
    await app.close();
  });

  return {
    app,
    pi,
    options,
    control,
    state,
    alive: () => kill(state().pid, 0),
    requests: () => (existsSync(requests) ? readFileSync(requests, 'utf8').trim().split('\n') : []),
    async nextOwner() {
      const next = await startApplication(options);

      cleanup.push(next.close);

      return next;
    },
  };
}
