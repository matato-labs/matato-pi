import { appendFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

import { allTasks, botInstructions, mainTasks } from './cases.mjs';
import { configuration, fingerprint } from './configuration.mjs';
import { clearContext, promptCommand, runPrompt, startTrial } from './application.mjs';
import { assertPortFree, startLocalModel } from './localModel.mjs';
import { acceptancePassed, createdRecord, inspectTurn, scoreAnswer, scoreJsonResponse, summarizeJsonResponses } from './scoring.mjs';
import { readState, scoreState, seedDistractors } from './state.mjs';

const save = (path, value) => writeFile(path, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx' });
const interruption = new AbortController();
let ownedApplication;
let ownedModel;
let trial;
let cleanupPromise;

function cleanup() {
  return cleanupPromise ??= (async () => {
    const errors = [];
    try { await ownedApplication?.close(); } catch (error) { errors.push(error.message); }
    try { await ownedModel?.close(); } catch (error) { errors.push(error.message); }
    if (trial) {
      try { await assertPortFree(Number(new URL(trial.url).port)); }
      catch (error) { errors.push(`App port not free: ${error.message}`); }
    }
    return { checkedAt: new Date().toISOString(), errors, passed: errors.length === 0 };
  })();
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    interruption.abort(new Error(`Interrupted by ${signal}`));
    process.exitCode = signal === 'SIGINT' ? 130 : 143;
    void Promise.allSettled([ownedApplication?.close(), ownedModel?.close()]);
  });
}

async function executeTask(task, index, { options, bots, targets }) {
  const directory = join(options.root, `${String(index + 1).padStart(2, '0')}-${task.id}`);
  await mkdir(directory);
  const bot = bots[task.bot];
  const identity = { owner: bot.agent.id, sessionId: bot.session.id };
  const before = readState(trial.databasePath);
  const eventOffset = trial.runtimeEvents.length;
  const started = performance.now();
  await save(join(directory, 'before.json'), before);
  await save(join(directory, 'command.json'), { operatorGrant: promptCommand(task).allow_global_memory_write === true, path: `/api/ui/sessions/${bot.session.id}/command`, body: promptCommand(task) });
  let turn = null;
  let error = null;
  try {
    interruption.signal.throwIfAborted();
    const cold = await clearContext(trial, bot.session.id, join(directory, 'transcripts'));
    await save(join(directory, 'cold.json'), cold);
    turn = await runPrompt(trial, bot.session.id, task, { timeoutMs: options.timeoutMs, signal: interruption.signal });
  } catch (failure) {
    error = failure.message;
    try { await trial.request(`/api/ui/sessions/${bot.session.id}/stop`); }
    catch (stopError) { error += `; stop: ${stopError.message}`; }
  }
  const snapshot = trial.services.sessions.snapshot(bot.session.id);
  const messages = snapshot.view.messages;
  const events = trial.runtimeEvents.slice(eventOffset);
  const after = readState(trial.databasePath);
  const observation = inspectTurn(messages);
  const answerScore = scoreAnswer(task, observation);
  const stateScore = scoreState(task, before.rows, after.rows, { identity, observation, targets });
  const executions = events.filter(item => item.event?.type === 'tool_execution_start');
  const results = events.filter(item => item.event?.type === 'tool_execution_end');
  const toolErrors = observation.tools.filter(tool => tool.isError);
  const result = {
    id: task.id, suite: index < mainTasks.length ? 'main' : 'supplemental', kind: task.kind, bot: task.bot,
    passed: false,
    error, elapsedMs: performance.now() - started, turn, identity, final: observation.final,
    answerScore, jsonResponseScore: scoreJsonResponse(task, observation.final), stateScore,
    toolCalls: observation.calls, executedCalls: executions.length, actualResults: results.length,
    toolErrors, usage: observation.usage, usageComplete: observation.usageComplete,
    usageMessages: observation.usageMessages, assistantMessages: observation.assistantMessages,
  };
  result.passed = acceptancePassed(result);
  const created = createdRecord(task, observation, after.rows, identity);
  if (task.kind === 'write' && stateScore.passed && created) targets[task.id] = created.id;
  await save(join(directory, 'evidence.json'), { task, before, after, messages, events, targets: { ...targets }, result });
  await appendFile(join(options.root, 'attempts.jsonl'), `${JSON.stringify(result)}\n`, { mode: 0o600 });
  console.log(`${result.passed ? 'PASS' : 'FAIL'} ${task.id}: ${result.executedCalls} executed calls`);
  return result;
}

function summarize(results) {
  return Object.fromEntries(['main', 'supplemental'].map(suite => {
    const rows = results.filter(result => result.suite === suite);
    const tasks = suite === 'main' ? mainTasks : allTasks.slice(mainTasks.length);
    const expected = tasks.length;
    const jsonResponse = summarizeJsonResponses(rows, tasks);
    return [suite, { jsonResponse, expected, attempted: rows.length, passed: rows.filter(row => row.passed).length, failed: rows.filter(row => !row.passed).length, notAttempted: expected - rows.length, usageComplete: rows.length === expected && rows.every(row => row.usageComplete), passedAll: rows.length === expected && rows.every(row => row.passed) }];
  }));
}

async function main() {
  const generated = fileURLToPath(new URL('../generated/', import.meta.url));
  await mkdir(generated, { recursive: true });
  const root = await mkdtemp(join(generated, 'productionTrial-'));
  console.log(`Artifacts: ${root}`);
  const results = [];
  let fatal = null;
  let options;
  await save(join(root, 'invocation.json'), { argv: process.argv, startedAt: new Date().toISOString(), root });
  try {
    options = await configuration(root);
    await save(join(generated, `productionTrial-${options.attempt}.attempt.json`), { attempt: options.attempt, root, createdAt: new Date().toISOString() });
    await save(join(root, 'metadata.json'), { attempt: options.attempt, ...await fingerprint(options, allTasks, botInstructions) });
    interruption.signal.throwIfAborted();
    await startLocalModel(options, model => {
      ownedModel = model;
      if (interruption.signal.aborted) void model.close();
    });
    interruption.signal.throwIfAborted();
    trial = await startTrial({ ...options, onOwner: owner => {
      ownedApplication = owner;
      if (interruption.signal.aborted) void owner.close();
    } });
    interruption.signal.throwIfAborted();
    const bots = {};
    for (const name of ['planner', 'operations']) bots[name] = await trial.createBot(`Synthetic production ${name}`);
    await save(join(root, 'bots.json'), bots);
    const seeds = options.distractors ? seedDistractors(trial, bots) : [];
    await save(join(root, 'operator-seeds.json'), { purpose: 'Optional background archives only; no target answers preseeded', records: seeds });
    const targets = {};
    for (const [index, task] of allTasks.entries()) {
      interruption.signal.throwIfAborted();
      results.push(await executeTask(task, index, { options, bots, targets }));
    }
  } catch (error) { fatal = error.stack ?? error.message; process.exitCode ||= 1; }
  finally {
    const cleanupResult = await cleanup();
    const summary = summarize(results);
    await save(join(root, 'summary.json'), { attempt: options?.attempt ?? null, fatal, cleanup: cleanupResult, summary, results, completedAt: new Date().toISOString() });
    if (fatal || !cleanupResult.passed || Object.values(summary).some(suite => !suite.passedAll)) process.exitCode ||= 1;
  }
}

await main();
