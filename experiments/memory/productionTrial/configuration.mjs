import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('../../../', import.meta.url));
export const sha256 = value => createHash('sha256').update(value).digest('hex');

export async function configuration(root, args = process.argv.slice(2)) {
  const value = name => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const allowed = ['runtime', 'attempt', 'timeout', 'pi', 'model', 'provider', 'distractors'];
  assert(args.every(arg => allowed.some(name => arg.startsWith(`--${name}=`))), 'Unsupported argument; see reportProtocol.md');
  const attempt = value('attempt');
  assert(attempt && /^[a-zA-Z0-9_-]+$/.test(attempt), '--attempt=<new-label> is required');
  const runtime = resolve(value('runtime') ?? join(repository, 'experiments/memory/agentRuntime'));
  const rawModels = await readFile(join(runtime, 'models.json'), 'utf8');
  const models = JSON.parse(rawModels);
  const provider = value('provider') ?? Object.keys(models.providers)[0];
  const providerConfig = models.providers[provider];
  const selected = providerConfig?.models.find(model => model.id === (value('model') ?? providerConfig.models[0].id));
  assert(selected, 'Model not found in runtime models.json');
  const url = new URL(providerConfig.baseUrl);
  assert(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname) && !url.username && !url.password, 'Local-only model URL required');
  const timeoutMs = Number(value('timeout') ?? 180) * 1000;
  assert([180_000, 300_000].includes(timeoutMs), '--timeout must be 180 or 300');
  assert(!value('distractors') || ['0', '12'].includes(value('distractors')), '--distractors must be 0 or 12');
  const agentDirectory = join(root, 'piAgent');
  await mkdir(agentDirectory, { recursive: true });
  // Copy only the selected local provider. Never load ambient credentials or remote providers.
  const isolatedModels = JSON.stringify({ providers: { [provider]: providerConfig } }, null, 2);
  const settings = { compaction: { enabled: false }, retry: { enabled: false } };
  await writeFile(join(agentDirectory, 'models.json'), isolatedModels, { mode: 0o600 });
  await writeFile(join(agentDirectory, 'settings.json'), JSON.stringify(settings), { mode: 0o600 });
  const executable = value('pi') ?? 'pi';
  const executableArgs = ['--offline', '--no-extensions', '--no-mcp', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-context-files', '--provider', provider, '--extension', join(repository, 'experiments/memory/productionTrial/budgetExtension.ts'), '--extension', join(repository, 'pi-package/extensions/memory.ts'), '--tools', 'memorySearch,memoryCreate,memoryUpdate,memoryDelete', '--system-prompt', 'You are a personal assistant. Complete the user task using the available memory tools. Never invent missing facts.'];
  return {
    root, runtime, attempt, executable, executableArgs, model: `${provider}/${selected.id}`, timeoutMs,
    distractors: value('distractors') === '12', port: Number(url.port || 80), settings, selected, rawModels,
    environment: { PI_CODING_AGENT_DIR: agentDirectory, PI_CODING_AGENT_SESSION_DIR: join(root, 'sessions'), PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1', PI_TELEMETRY: '0' },
  };
}

async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function cachedWeights(directory) {
  const entries = await readdir(directory, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  return entries.filter(entry => entry.isFile() && entry.name.endsWith('.gguf')).map(entry => join(directory, entry.name)).sort();
}

async function runtimeSources(runtime) {
  const entries = await readdir(runtime, { withFileTypes: true });
  return entries.filter(entry => entry.isFile() && /\.(json|sh|patch|sha256|cpp|md|mjs)$/.test(entry.name)).map(entry => join(runtime, entry.name)).sort();
}

export async function fingerprint(options, tasks, instructions) {
  const files = ['experiments/memory/agentTrial/tasks.mjs', 'pi-package/extensions/memory.ts', 'src/pi/index.ts', 'src/server/api/memory.ts', 'src/storage/memoryRepository.ts', 'src/domain/memory/service.ts'];
  const harness = await readdir(join(repository, 'experiments/memory/productionTrial'));
  files.push(...harness.filter(name => /\.(mjs|md|ts)$/.test(name)).map(name => `experiments/memory/productionTrial/${name}`));
  const hashes = {};
  for (const file of files) hashes[file] = sha256(await readFile(join(repository, file)));
  const server = await readFile(join(options.runtime, 'server.sh'), 'utf8');
  const declared = [...server.matchAll(/(--model|exec)\s+(?:"([^"]+)"|'([^']+)'|([^\s\\]+))/g)].map(match => ({ kind: match[1], path: resolve(options.runtime, match[2] ?? match[3] ?? match[4]) }));
  const directories = new Set([join(options.runtime, '.cache'), ...declared.filter(entry => entry.kind === '--model').map(entry => dirname(entry.path))]);
  const cached = await Promise.all([...directories].map(cachedWeights));
  const runtimeFiles = new Set([...declared.map(entry => entry.path), ...cached.flat(), ...await runtimeSources(options.runtime)]);
  for (const file of runtimeFiles) hashes[file] = await hashFile(file);
  return {
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repository, encoding: 'utf8' }).trim(),
    gitStatus: execFileSync('git', ['status', '--porcelain'], { cwd: repository, encoding: 'utf8' }),
    piVersion: execFileSync(options.executable, ['--version'], { encoding: 'utf8' }).trim(),
    runtime: options.runtime, model: options.model, selected: options.selected, models: options.rawModels,
    server, serverHash: sha256(server), hashes, executableArgs: options.executableArgs, settings: options.settings,
    prompts: tasks, instructions, promptsHash: sha256(JSON.stringify({ tasks, instructions })), timeoutMs: options.timeoutMs,
  };
}
