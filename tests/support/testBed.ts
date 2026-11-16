import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { listeningUrl, runCli } from './cli.ts';
import { createEnvironment } from './environment.ts';
import { createHttpClient } from './http.ts';
import { createMockPi } from './pi/mockPi.ts';
import type { PiScenario } from './pi/scenario.ts';
import { connectEvents } from './webSocket.ts';

interface TestBedOptions {
  environment?: NodeJS.ProcessEnv;
  imports?: Array<string>;
}

export async function createTestBed(scenario: PiScenario = {}, options: TestBedOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), 'matato-pi-e2e-'));
  const pi = createMockPi(root, scenario);
  const environment = { ...createEnvironment(root, pi.path), ...options.environment };
  const launch = () => runCli(['backend'], environment, options.imports);
  let cli = launch();
  let url: string;
  let closed = false;
  const sockets = new Set<Awaited<ReturnType<typeof connectEvents>>>();

  async function stop(): Promise<void> {
    for (const socket of sockets) socket.close();
    sockets.clear();
    await cli.stop();
    if (pi.runningPids().length)
      throw new Error(`Mock Pi termination unconfirmed; retained test bed at ${root}`);
  }

  async function close(): Promise<void> {
    if (closed) return;
    try {
      await stop();
    } finally {
      // Retain evidence if any process may still own the test bed.
      if (
        (cli.child.exitCode !== null || cli.child.signalCode !== null) &&
        !pi.runningPids().length
      ) {
        rmSync(root, { recursive: true, force: true });
        closed = true;
      }
    }
  }

  try {
    url = await listeningUrl(cli.child);
  } catch (error) {
    try {
      await close();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Test bed startup and cleanup failed');
    }
    throw error;
  }

  return {
    root,
    environment,
    pi,
    ...createHttpClient(() => url),
    get url() {
      return url;
    },
    get cli() {
      return cli;
    },
    async events(sessionId: string) {
      const socket = await connectEvents(url, sessionId);
      sockets.add(socket);
      return socket;
    },
    async restart(): Promise<void> {
      await stop();
      cli = launch();
      url = await listeningUrl(cli.child);
    },
    close,
  };
}

export type TestBed = Awaited<ReturnType<typeof createTestBed>>;
