import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { expect, onTestFinished, test } from 'vitest';

import { createPi } from '../src/pi/index.ts';
import { createSecretStoreFixture } from './secretStoreFixture.ts';
import { startApplication } from '../src/server/bootstrap.ts';

test.skipIf(process.platform !== 'linux')(
  'runtime self-deletion stops Pi and its active tool process while preserving files',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'applicationBotDeletion'));

    writeFileSync(join(root, 'index.html'), '<div>Fixture</div>');
    const pi = createPi({
      executable: process.execPath,
      executableArgs: [resolve('tests/piFixture.mjs')],
      workingDirectory: root,
      environment: { ...process.env, FIXTURE_CHILD: join(root, 'childPid') },
      shutdownGraceMs: 30,
      commandTimeoutMs: 500,
    });
    const backend = await startApplication({
      dataDirectory: root,
      sessionDirectory: join(root, 'sessions'),
      uiDirectory: root,
      port: 0,
      startWorkers: false,
      telemetryEndpoint: '',
      secretStore: createSecretStoreFixture(),
      pi,
    });

    onTestFinished(async () => {
      await backend.close();
      rmSync(root, { recursive: true, force: true });
    });
    const { services } = backend;

    services.sessions.start();

    const agent = services.agents.create({ name: 'Self-delete real runtime' });
    const session = await services.sessions.createForAgent(agent.id);
    const turn = services.sessions.submitTurn(session.id, 'child', 'test', { message: 'child' });

    await expect.poll(() => existsSync(join(root, 'childPid'))).toBe(true);
    const pid = Number(readFileSync(join(root, 'childPid'), 'utf8'));
    const context = services.sessions.peerContext(session.id);
    const token = services.bridge.issue(session.id, agent.id, context.generation);
    const response = await fetch(`${backend.url}/api/internal/agents/self`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${token}`, 'x-matato-pi-session': session.id },
    });

    expect(response.status).toBe(204);
    expect(services.agents.get(agent.id)).toBeNull();
    expect(services.sessions.get(session.id)).toBeNull();
    expect(services.sessions.getTurn(turn.id)).toBeNull();
    expect(existsSync(session.session_file!)).toBe(true);
    expect(() => services.sessions.peerContext(session.id)).toThrow();
    await expect
      .poll(() => {
        try {
          return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.startsWith('Z') ?? false;
        } catch {
          return true;
        }
      })
      .toBe(true);
  },
);
