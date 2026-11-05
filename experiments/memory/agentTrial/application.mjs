import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApplication } from '../../../src/server/bootstrap.ts';
import { createPi } from '../../../src/pi/index.ts';
import { botInstructions } from './tasks.mjs';

const repository = fileURLToPath(new URL('../../../', import.meta.url));

export async function startTrial(options) {
  const { root, executable = 'pi', executableArgs = [], environment = {}, model } = options;
  const data = join(root, 'application');
  const home = join(root, 'home');
  await Promise.all([data, home].map(path => mkdir(path, { recursive: true })));
  let running;
  const pi = createPi({
    executable,
    executableArgs,
    workingDirectory: data,
    environment: { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), ...environment },
    baseUrl: () => running?.url ?? '',
    bridge: {
      issue: (...args) => running.services.bridge.issue(...args),
      revoke: (...args) => running.services.bridge.revoke(...args),
      updateGeneration: (...args) => running.services.bridge.updateGeneration(...args),
    },
    commandTimeoutMs: 120_000,
  });
  const owner = createApplication({
    port: options.port ?? 0,
    dataDirectory: data,
    sessionDirectory: join(root, 'sessions'),
    uiDirectory: join(repository, 'dist/ui'),
    startWorkers: false,
    telemetryEndpoint: '',
    pi,
  });
  running = await owner.start();
  running.services.sessions.start();

  async function request(path, body, method = 'POST') {
    const response = await fetch(`${running.url}${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    return response.status === 204 ? null : response.json();
  }

  async function createBot(name) {
    const { agent } = await request('/api/ui/agents', { name, instructions: botInstructions, model, thinking_level: 'off' });
    const { session } = await request('/api/ui/sessions', { agent_id: agent.id });
    return { agent, session };
  }

  return { ...running, root, owner, request, createBot };
}

export async function clearSyntheticContext(trial, sessionId, archive) {
  const metadata = trial.services.sessions.get(sessionId);
  await trial.request(`/api/ui/sessions/${sessionId}/stop`);
  if (!metadata.session_file) return;
  assert(metadata.session_file.startsWith(`${join(trial.root, 'sessions')}/`), 'Refuse to reset a transcript outside this trial');
  const original = await readFile(metadata.session_file, 'utf8');
  const header = JSON.parse(original.split('\n')[0]);
  assert.equal(header.type, 'session');
  assert.equal(header.version, 3);
  assert.equal(header.id, metadata.pi_session_id);
  await mkdir(archive, { recursive: true });
  await writeFile(join(archive, `${sessionId}-${Date.now()}.jsonl`), original, { mode: 0o600 });
  await writeFile(metadata.session_file, `${JSON.stringify(header)}\n`, { mode: 0o600 });
  const snapshot = trial.services.sessions.snapshot(sessionId);
  assert.equal(snapshot.view.messages.length, 0, 'Fixture reset did not remove conversation history');
  assert.equal(trial.services.sessions.get(sessionId).agent_id, metadata.agent_id);
}

export async function runPrompt(trial, sessionId, prompt, timeoutMs = 180_000) {
  const previous = new Set(trial.services.sessions.turns(sessionId).map(turn => turn.id));
  await trial.request(`/api/ui/sessions/${sessionId}/command`, { type: 'prompt', message: prompt });
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const turn = trial.services.sessions.turns(sessionId).find(item => !previous.has(item.id));
    if (turn && ['completed', 'failed', 'cancelled', 'uncertain'].includes(turn.status)) {
      return { turn, snapshot: trial.services.sessions.snapshot(sessionId) };
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }

  await trial.request(`/api/ui/sessions/${sessionId}/stop`);
  throw new Error(`Task timed out after ${timeoutMs} ms`);
}
