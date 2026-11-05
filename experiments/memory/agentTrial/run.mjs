import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

import { startTrial, clearSyntheticContext, runPrompt } from './application.mjs';
import { startLocalModel } from './localServer.mjs';
import { tasks, inspectTurn, scoreTask, messageText } from './tasks.mjs';
import { seedDistractors, readMemoryState, scoreState } from './state.mjs';

const directory = fileURLToPath(new URL('.', import.meta.url));
const model = 'memory-local/qwen3-1.7b-local';
const methods = process.argv.find(argument => argument.startsWith('--methods='))?.split('=')[1].split(',') ?? ['file', 'fts', 'vector', 'none'];
const pilot = process.argv.includes('--pilot');
const selectedTasks = pilot ? tasks.filter(task => ['remember-trip', 'plan-trip'].includes(task.id)) : tasks;
let activeTrial;
let activeModel;
let stopping = false;

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    stopping = true;
    void (async () => {
      await activeTrial?.owner.close();
      await activeModel?.close();
      process.exitCode = 130;
    })().catch(error => console.error(`Cleanup failed: ${error.message}`));
  });
}

if (!methods.length || methods.some(method => !['file', 'fts', 'vector', 'none'].includes(method))) throw new Error('Invalid trial methods');

async function configuration(root, method) {
  const agentDirectory = join(root, 'piAgent');
  await mkdir(agentDirectory, { recursive: true });
  await writeFile(join(agentDirectory, 'models.json'), await readFile(new URL('../agentRuntime/models.json', import.meta.url)));
  await writeFile(join(agentDirectory, 'settings.json'), JSON.stringify({ compaction: { enabled: false }, retry: { enabled: false } }));
  const executableArgs = ['--offline', '--no-extensions', '--no-mcp', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-context-files',
    '--provider', 'memory-local', '--system-prompt', 'You are a personal assistant. Complete the user task using the available memory tools. Never invent missing facts.'];
  if (method === 'none') executableArgs.push('--no-tools');
  else executableArgs.push('--extension', fileURLToPath(new URL('../agentTrialTools/extension.ts', import.meta.url)), '--tools', 'memoryWrite,memorySearch,memoryDelete');
  const storage = { root: join(root, 'memory'), trial: 'bot-workflows', backend: method === 'none' ? 'file' : method };
  return {
    root, model, executableArgs, storage,
    environment: {
      PI_CODING_AGENT_DIR: agentDirectory,
      PI_CODING_AGENT_SESSION_DIR: join(root, 'sessions'),
      PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1', PI_TELEMETRY: '0', MEMORY_OFFLINE: '1',
      MEMORY_TRIAL_ROOT: storage.root, MEMORY_TRIAL_NAMESPACE: storage.trial, MEMORY_TRIAL_BACKEND: storage.backend,
    },
  };
}

function summarizeTask({ task, observation, state, method, elapsedMs }) {
  const score = scoreTask(task, observation);
  if (method === 'none' && !['write', 'update', 'delete'].includes(task.kind)) {
    score.evidencePresent = true;
    score.passed = Boolean(observation.final) && score.correctAnswer && score.violations.length === 0;
  }
  return {
    id: task.id, bot: task.bot, kind: task.kind, prompt: task.prompt,
    passed: score.passed && state.passed,
    answerScore: score, stateScore: state, elapsedMs,
    final: observation.final,
    toolCalls: observation.calls,
    toolErrors: observation.tools.filter(tool => tool.isError).map(tool => ({ name: tool.toolName, text: messageText(tool) })),
    searchResultCharacters: observation.tools.filter(tool => tool.toolName === 'memorySearch').reduce((sum, tool) => sum + messageText(tool).length, 0),
    usage: observation.usage, usageMessages: observation.usageMessages, assistantMessages: observation.assistantMessages,
  };
}

async function runTask({ trial, task, bot, method, runDirectory, storage, results }) {
  await clearSyntheticContext(trial, bot.session.id, join(runDirectory, 'transcripts', method));
  const before = await readMemoryState(storage, bot.agent.id);
  const started = performance.now();
  console.log(`${method}: ${task.id}`);
  try {
    const { turn, snapshot } = await runPrompt(trial, bot.session.id, task.prompt);
    const observation = inspectTurn(snapshot.view.messages);
    const after = await readMemoryState(storage, bot.agent.id);
    const state = scoreState(task, before, after, bot.agent.id);
    const result = summarizeTask({ task, observation, state, method, elapsedMs: performance.now() - started });
    result.turnStatus = turn.status;
    result.turnError = turn.error;
    result.passed &&= turn.status === 'completed';
    results.tasks.push(result);
    await writeFile(join(runDirectory, `${method}-${task.id}.json`), JSON.stringify({ turn, messages: snapshot.view.messages, before, after }, null, 2));
    console.log(`  ${result.passed ? 'PASS' : 'FAIL'} ${(result.elapsedMs / 1000).toFixed(1)}s ${JSON.stringify(result.final)}`);
  } catch (error) {
    results.tasks.push({ id: task.id, bot: task.bot, kind: task.kind, passed: false, error: error.message, elapsedMs: performance.now() - started });
    console.error(`  ERROR ${error.message}`);
    await trial.request(`/api/ui/sessions/${bot.session.id}/stop`);
  }
}

async function runMethod(runDirectory, method, onProgress) {
  const options = await configuration(join(runDirectory, method), method);
  if (stopping) throw new Error('Trial interrupted');
  const trial = await startTrial(options);
  activeTrial = trial;
  const results = { method, url: trial.url, bots: {}, tasks: [] };
  try {
    for (const name of ['planner', 'operations']) results.bots[name] = await trial.createBot(`Synthetic ${name} ${method}`);
    if (method !== 'none') await seedDistractors(options.storage, Object.values(results.bots).map(bot => bot.agent.id));
    for (const task of selectedTasks) {
      if (stopping) throw new Error('Trial interrupted');
      await runTask({ trial, task, bot: results.bots[task.bot], method, runDirectory, storage: options.storage, results });
      await writeFile(join(runDirectory, `${method}-partial.json`), JSON.stringify(results, null, 2));
      await onProgress(results);
    }
    for (const bot of Object.values(results.bots)) await clearSyntheticContext(trial, bot.session.id, join(runDirectory, 'transcripts', method));
    return results;
  } finally {
    await trial.owner.close();
    activeTrial = undefined;
  }
}

async function main() {
  const generated = fileURLToPath(new URL('../generated/', import.meta.url));
  await mkdir(generated, { recursive: true });
  const runDirectory = await mkdtemp(join(generated, 'agentTrial-'));
  const results = { startedAt: new Date().toISOString(), model, pilot, methods, runDirectory, methodology: 'Actual app HTTP bot creation and task submission; real local Pi workers; synthetic transcript fixture reset before each task; only memory tools enabled; 12 harness-written distractors per bot.', runs: [] };
  const save = async () => writeFile(join(runDirectory, 'results.json'), JSON.stringify(results, null, 2));
  await save();
  console.log(`Artifacts: ${runDirectory}`);
  const server = await startLocalModel(join(runDirectory, 'llama-server.log'));
  activeModel = server;
  try {
    for (const method of methods) {
      const completed = await runMethod(runDirectory, method, async partial => {
        results.current = partial;
        await save();
      });
      results.runs.push(completed);
      delete results.current;
      await save();
    }
    results.completedAt = new Date().toISOString();
    await save();
    await writeFile(join(directory, pilot ? 'pilotResults.json' : 'results.json'), JSON.stringify(results, null, 2));
  } finally {
    await server.close();
    activeModel = undefined;
  }
}

await main();
