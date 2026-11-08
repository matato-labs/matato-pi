import { expect, test } from 'vitest';

import { join, resolve } from 'node:path';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

import { PiProcess, createPi } from '../src/pi/index.ts';
import { sessionFixture } from './sessionsFixture.ts';

test('correlates out-of-order responses and isolates one timeout without retrying', async () => {
  const process = new PiProcess({
    executable: globalThis.process.execPath,
    args: [resolve('tests/piRpcFixture.mjs')],
    cwd: globalThis.process.cwd(),
    environment: {},
    // Include cold Node startup under parallel CI load, not only fixture response time.
    timeoutMs: 2000,
    shutdownGraceMs: 10,
    onEvent: () => {},
    onExit: () => {},
  });

  try {
    const models = process.request({ type: 'get_available_models' });
    const state = process.request({ type: 'get_state' });

    expect((await state).data?.sessionId).toBe('second');
    expect((await models).data?.models?.[0]?.id).toBe('first');
    await expect(process.request({ type: 'get_messages' })).rejects.toThrow('uncertain');
    expect((await process.request({ type: 'abort' })).success).toBe(true);
  } finally {
    await process.stop();
  }
});

test('protocol failure rejects pending callers and stops child; missing executable fails cleanly', async () => {
  let exit = '';
  const child = new PiProcess({
    executable: process.execPath,
    args: [resolve('tests/piRpcFixture.mjs')],
    cwd: process.cwd(),
    environment: {},
    timeoutMs: 2000,
    shutdownGraceMs: 10,
    onEvent: () => {},
    onExit: (error) => {
      exit = error;
    },
  });

  await expect(child.request({ type: 'get_commands' })).rejects.toThrow('malformed JSON');

  await child.stop();

  expect(exit).toContain('malformed JSON');
  await expect(child.request({ type: 'abort' })).rejects.toThrow('malformed JSON');

  const missing = new PiProcess({
    executable: '/missing/pi',
    args: [],
    cwd: process.cwd(),
    environment: {},
    onEvent: () => {},
    onExit: () => {},
  });

  await expect(missing.request({ type: 'get_state' })).rejects.toThrow('Could not start Pi');

  await missing.stop();
});

test('failed startup preserves the canonical bot conversation and removes its exclusive header', async () => {
  const fixture = sessionFixture({
    pi: createPi({ executable: '/missing/pi', workingDirectory: process.cwd() }),
  });

  try {
    await expect(fixture.sessions.create()).rejects.toThrow('Could not start Pi');
    expect(fixture.sessions.list()).toMatchObject([
      { agent_id: 1, session_file: null, status: 'failed' },
    ]);
    expect(readdirSync(join(fixture.root, 'history'))).toEqual([]);
  } finally {
    await fixture.close();
  }
});

test('bridge issues one process credential, advances generation at each turn and revokes on stop', async () => {
  const scopes = new Map<string, { token: string; generation: string }>();
  const bridge = {
    issue: (id: string, _agentId: number | null, generation: string) => {
      scopes.set(id, { token: 'scoped', generation });

      return 'scoped';
    },
    revoke: (id: string) => {
      scopes.delete(id);
    },
    updateGeneration: (id: string, generation: string) => {
      scopes.get(id)!.generation = generation;
    },
  };
  const root = mkdtempSync(join(tmpdir(), 'piEnv'));
  let timezone = 'Europe/Berlin';
  const pi = createPi({
    executable: process.execPath,
    executableArgs: [resolve('tests/piFixture.mjs')],
    workingDirectory: root,
    packageRoot: '/fixture/package',
    memoryDirectory: join(root, 'memory'),
    customPackageRoot: join(root, 'custom-pi-package'),
    databasePath: join(root, 'matato-pi.sqlite3'),
    timezone: () => timezone,
    environment: {
      ...process.env,
      PORT: '9999',
      MATATO_PI_MEMORY_DIR: '/untrusted/parent/memory',
      SECRET_KEY_BASE: 'parentSecret',
      FIXTURE_ENV: join(root, 'env.json'),
    },
    bridge,
    baseUrl: () => 'http://127.0.0.1:4567',
    shutdownGraceMs: 10,
  });
  const fixture = sessionFixture({ pi });

  try {
    const agent = fixture.agents.create({
      name: 'Custom bot',
      instructions: 'Keep replies short.',
    });
    const session = await fixture.sessions.createForAgent(agent.id, {
      identity: 'Session identity',
    });
    const initial = scopes.get(session.id)!.generation;
    const capture = JSON.parse(readFileSync(join(root, 'env.json'), 'utf8')) as {
      environment: Record<string, string>;
      arguments: Array<string>;
      cwd: string;
    };

    expect(capture.environment.PORT).toBe('4567');
    expect(capture.environment.API_TOKEN).toBe('scoped');
    expect(capture.environment.MATATO_PI_BRIDGE_TOKEN).toBe('scoped');
    expect(capture.environment.MATATO_PI_SESSION_ID).toBe(session.id);
    expect(capture.environment.SECRET_KEY_BASE).toBeUndefined();
    expect(capture.environment.MATATO_PI_AGENT_ID).toBe(String(session.agent_id));
    expect(capture.cwd).toBe(root);
    expect(capture.arguments.filter((argument) => argument === '--extension')).toHaveLength(2);
    expect(capture.arguments).toContain('/fixture/package');
    expect(capture.arguments).toContain(join(root, 'custom-pi-package'));
    expect(capture.arguments).toContain('--approve');
    expect(capture.environment.MATATO_PI_MEMORY_DIR).toBe(join(root, 'memory'));
    // Addenda preserve APPEND_SYSTEM.md through explicit discovery (piAppendPrompt.test.ts).
    expect(capture.arguments.join(' ')).toContain('MATATO_PI_HOST_CONTEXT');
    expect(capture.arguments.join(' ')).toContain('Use the memory skill');
    expect(
      capture.arguments.filter((argument) => argument === '--append-system-prompt'),
    ).toHaveLength(3);
    const instructions = capture.arguments.find((argument) =>
      argument.startsWith('Work proactively'),
    )!;
    for (const text of [
      'Work proactively',
      'task-specific SQLite databases',
      'Use absolute paths to this workspace',
      root,
      join(root, 'custom-pi-package'),
      'skills/<name>/SKILL.md',
      'Never read, modify, replace, or delete',
      join(root, 'matato-pi.sqlite3'),
      'WAL, SHM, and journal',
      'Use application tools',
      'User timezone: Europe/Berlin.',
      'Session identity',
      'Agent Custom bot:\nKeep replies short.',
    ])
      expect(instructions).toContain(text);

    const turn = fixture.sessions.submitTurn(session.id, 'generation', 'test', { message: 'done' });

    await fixture.sessions.waitTurn(turn.id);

    expect(scopes.get(session.id)?.generation).not.toBe(initial);
    expect(scopes.get(session.id)?.generation).toBe(
      fixture.sessions.peerContext(session.id).generation,
    );

    await fixture.sessions.stop(session.id);

    expect(scopes.has(session.id)).toBe(false);

    timezone = 'America/New_York';
    await fixture.sessions.createForAgent(agent.id);
    const nextCapture = JSON.parse(readFileSync(join(root, 'env.json'), 'utf8')) as {
      arguments: Array<string>;
    };
    const nextInstructions = nextCapture.arguments.find((argument) =>
      argument.startsWith('Work proactively'),
    )!;

    expect(nextInstructions).toContain('User timezone: America/New_York.');
    expect(nextInstructions).not.toContain('Europe/Berlin');
  } finally {
    await fixture.close();
    rmSync(root, { recursive: true, force: true });
  }
});
