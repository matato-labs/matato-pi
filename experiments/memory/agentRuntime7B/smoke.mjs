import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertPortFree, launch, request, stop, waitHealthy, waitPi } from './ownedProcess.mjs';
import { alias, provider, systemPrompt, verify } from './smokeChecks.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const cache = resolve(root, '.cache');
const workspace = resolve(cache, 'workspace');
const attempt = process.argv[2];
assert(['1', '2'].includes(attempt), 'Use attempt 1 or 2');
const evidencePath = resolve(root, `attempt${attempt}.json`);
const interrupted = new AbortController();
const onSignal = () => interrupted.abort(new Error('Smoke interrupted'));
const state = { server: null, pi: null, synthetic: null };
const evidence = {
  outcome: 'failed', attempt, alias, provider, systemPrompt,
  baseUrl: 'http://127.0.0.1:18083/v1', startedAt: new Date().toISOString(),
  logs: {
    jsonl: resolve(cache, `attempt${attempt}.jsonl`),
    stderr: resolve(cache, `attempt${attempt}.stderr.log`),
    server: resolve(cache, `attempt${attempt}.server.log`),
    serverStdout: resolve(cache, `attempt${attempt}.server.stdout.log`),
  },
};

async function createSynthetic() {
  const code = randomBytes(16).toString('hex');
  const filename = `smoke-${randomBytes(8).toString('hex')}.txt`;
  const path = resolve(workspace, filename);
  await writeFile(path, `${code}\n`, { flag: 'wx' });
  state.synthetic = { code, filename, path, workspace };
  evidence.synthetic = state.synthetic;
}

async function runPi() {
  await createSynthetic();
  const prompt = `Use the read tool to read the file named ${state.synthetic.filename} in the current directory. Return only the code contained in that file, with no explanation.`;
  assert(!prompt.includes(state.synthetic.code) && !systemPrompt.includes(state.synthetic.code), 'Code leaked');
  evidence.piArgs = ['--mode', 'json', '--no-session', '--tools', 'read', '--system-prompt', systemPrompt, prompt];
  const started = Date.now();
  state.pi = launch(resolve(root, 'piLocal.sh'), evidence.piArgs,
    { stdout: evidence.logs.jsonl, stderr: evidence.logs.stderr });
  evidence.piPid = state.pi.child.pid;
  evidence.piExit = await waitPi(state.pi, interrupted.signal);
  evidence.piWallMs = Date.now() - started;
  assert(!state.pi.error, `Pi spawn failed: ${state.pi.error?.message}`);
  assert.equal(evidence.piExit.code, 0, 'Pi exited unsuccessfully');
  assert(!state.server.status && !state.server.error, 'Server exited during Pi invocation');
  const jsonl = await readFile(evidence.logs.jsonl, 'utf8');
  verify(jsonl.split('\n').filter(line => line.trim()).map(line => JSON.parse(line)), state.synthetic, evidence);
}

async function cleanupProcess(owned, errors) {
  try { await stop(owned); } catch (error) { errors.push(error.message); }
}

async function cleanupFile(errors) {
  if (!state.synthetic) return;
  try {
    await unlink(state.synthetic.path);
    evidence.syntheticFileRemoved = true;
  } catch (error) { errors.push(error.message); }
}

async function cleanup() {
  const errors = [];
  await cleanupProcess(state.pi, errors);
  await cleanupProcess(state.server, errors);
  await cleanupFile(errors);
  evidence.processExits = { pi: state.pi?.status ?? null, server: state.server?.status ?? null };
  try {
    await assertPortFree();
    evidence.portFreeAfter = true;
  } catch (error) {
    evidence.portFreeAfter = false;
    errors.push(error.message);
  }
  if (errors.length) {
    evidence.cleanupErrors = errors;
    evidence.outcome = 'failed';
  }
}

async function main() {
  // Reserve this attempt before starting: never overwrite an earlier failure or exceed two slots.
  await writeFile(evidencePath, '{}\n', { flag: 'wx' });
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    await assertPortFree();
    evidence.portFreeBefore = true;
    await mkdir(workspace, { recursive: true });
    const started = Date.now();
    state.server = launch(resolve(root, 'server.sh'), [],
      { stdout: evidence.logs.serverStdout, stderr: evidence.logs.server });
    evidence.serverPid = state.server.child.pid;
    evidence.health = await waitHealthy(state.server, interrupted.signal);
    evidence.serverReadyMs = Date.now() - started;
    evidence.models = await request('/v1/models', interrupted.signal);
    assert.deepEqual(evidence.models.data.map(model => model.id), [alias], 'Unexpected model alias');
    await runPi();
    evidence.outcome = 'passed';
  } catch (error) {
    evidence.error = error.stack;
  } finally {
    await cleanup();
    evidence.finishedAt = new Date().toISOString();
    await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
  console.log(JSON.stringify({ outcome: evidence.outcome, piWallMs: evidence.piWallMs, error: evidence.error }));
  if (evidence.outcome !== 'passed') process.exitCode = 1;
}

await main();
