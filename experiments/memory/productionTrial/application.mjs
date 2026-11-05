import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

import { createApplication } from '../../../src/server/bootstrap.ts';
import { createPi } from '../../../src/pi/index.ts';
import { botInstructions, hasGrant } from './cases.mjs';

const repository = fileURLToPath(new URL('../../../', import.meta.url));

export async function startTrial(options) {
  const data = join(options.root, 'application');
  const home = join(options.root, 'home');
  await Promise.all([data, home].map(path => mkdir(path, { recursive: true })));
  let running;
  const runtimeEvents = [];
  const realPi = createPi({
    executable: options.executable, executableArgs: options.executableArgs, workingDirectory: data,
    environment: { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), ...options.environment },
    baseUrl: () => running?.url ?? '',
    bridge: {
      issue: (...args) => running.services.bridge.issue(...args),
      revoke: (...args) => running.services.bridge.revoke(...args),
      updateGeneration: (...args) => running.services.bridge.updateGeneration(...args),
    },
    commandTimeoutMs: options.timeoutMs,
  });
  const pi = {
    ...realPi,
    start(start) {
      let completed = 0;
      const worker = realPi.start({ ...start, onEvent(event) {
        runtimeEvents.push({ sessionId: start.session.id, event });
        if (event.type === 'tool_execution_end' && /^memory(Search|Create|Update|Delete)$/.test(event.toolName)) {
          completed += 1;
          // No fourth memory HTTP action can use this worker's credential.
          if (completed === 3) running.services.bridge.revoke(start.session.id, start.generation);
        }
        start.onEvent(event);
      } });
      let checkedCold = false;
      return { ...worker, async request(command) {
        if (command.type === 'prompt' && !checkedCold) {
          const response = await worker.request({ type: 'get_messages' });
          runtimeEvents.push({ sessionId: start.session.id, coldRuntimeResponse: response });
          assert.equal(response.success, true, 'Cannot verify runtime cold context');
          assert.deepEqual(response.data?.messages, [], 'Runtime contains prior messages before task');
          checkedCold = true;
        }
        return worker.request(command);
      } };
    },
  };
  const owner = createApplication({ port: 0, dataDirectory: data, sessionDirectory: join(options.root, 'sessions'), uiDirectory: join(repository, 'dist/ui'), startWorkers: false, telemetryEndpoint: '', pi });
  options.onOwner?.(owner);
  try { running = await owner.start(); }
  catch (error) { await owner.close(); throw error; }
  running.services.sessions.start();
  const request = async (path, body, method = 'POST') => {
    const response = await fetch(`${running.url}${path}`, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    return response.status === 204 ? null : response.json();
  };
  const createBot = async name => {
    const { agent } = await request('/api/ui/agents', { name, instructions: botInstructions, model: options.model, thinking_level: 'off' });
    const { session } = await request('/api/ui/sessions', { agent_id: agent.id });
    return { agent, session };
  };
  return { ...running, root: options.root, owner, request, createBot, runtimeEvents, databasePath: join(data, 'matato-pi.sqlite3') };
}

export async function clearContext(trial, sessionId, archive) {
  await trial.request(`/api/ui/sessions/${sessionId}/stop`);
  const metadata = trial.services.sessions.get(sessionId);
  if (metadata.session_file) {
    assert(metadata.session_file.startsWith(`${join(trial.root, 'sessions')}/`), 'Transcript outside owned fixture');
    const original = await readFile(metadata.session_file, 'utf8');
    const header = JSON.parse(original.split('\n')[0]);
    assert.equal(header.type, 'session');
    assert.equal(header.version, 3);
    assert.equal(header.id, metadata.pi_session_id);
    await mkdir(archive, { recursive: true });
    await writeFile(join(archive, `${sessionId}.jsonl`), original, { mode: 0o600, flag: 'wx' });
    await writeFile(metadata.session_file, `${JSON.stringify(header)}\n`, { mode: 0o600 });
  }
  const snapshot = trial.services.sessions.snapshot(sessionId);
  assert.equal(snapshot.view.messages.length, 0, 'Cold context contains conversation history');
  assert.equal(trial.services.sessions.get(sessionId).agent_id, metadata.agent_id);
  return { sessionId, agentId: metadata.agent_id, piSessionId: metadata.pi_session_id, messages: snapshot.view.messages };
}

export function promptCommand(task) {
  return { type: 'prompt', message: task.prompt, ...(hasGrant(task) ? { allow_global_memory_write: true } : {}) };
}

export async function runPrompt(trial, sessionId, task, { timeoutMs, signal }) {
  const previous = new Set(trial.services.sessions.turns(sessionId).map(turn => turn.id));
  await trial.request(`/api/ui/sessions/${sessionId}/command`, promptCommand(task));
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    const turn = trial.services.sessions.turns(sessionId).find(item => !previous.has(item.id));
    if (turn && ['completed', 'failed', 'cancelled', 'uncertain'].includes(turn.status)) return turn;
    await delay(100);
  }
  throw new Error(`Task timed out after ${timeoutMs} ms; no retry`);
}
