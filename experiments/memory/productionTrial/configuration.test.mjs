import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { configuration, fingerprint, sha256 } from './configuration.mjs';
import { promptCommand } from './application.mjs';
import { allTasks, botInstructions, hasGrant } from './cases.mjs';

test('HTTP operator grant exists only on explicit fixtures and preserves original prompt', () => {
  for (const task of allTasks) {
    const command = promptCommand(task);
    assert.equal(command.message, task.prompt);
    assert.equal(command.allow_global_memory_write === true, hasGrant(task));
    if (!hasGrant(task)) assert.equal(Object.hasOwn(command, 'allow_global_memory_write'), false);
  }
});

test('runtime config preserves declared output limits and excludes discovered resources', async () => {
  const root = await mkdtemp(join(tmpdir(), 'productionTrial-config-'));
  try {
    for (const [runtimeName, port, maxTokens] of [['agentRuntime', 18081, 512], ['agentRuntimeNext', 18082, 1024], ['agentRuntime7B', 18083, 1024], ['agentRuntime7bSingleCall', 18084, 1024]]) {
      const options = await configuration(join(root, runtimeName), [`--attempt=test-${runtimeName}`, `--runtime=experiments/memory/${runtimeName}`]);
      assert.equal(options.port, port);
      assert.equal(options.selected.maxTokens, maxTokens);
      assert.equal(options.executableArgs.includes('--no-session'), false);
      assert.equal(options.executableArgs.includes('--no-context-files'), true);
      assert.equal(options.executableArgs.includes('--no-mcp'), true);
      assert.equal(options.executableArgs.filter(arg => arg === '--extension').length, 2);
      assert(options.executableArgs.some(arg => arg.endsWith('pi-package/extensions/memory.ts')));
      assert(options.executableArgs.some(arg => arg.endsWith('productionTrial/budgetExtension.ts')));
      const budgetIndex = options.executableArgs.findIndex(arg => arg.endsWith('productionTrial/budgetExtension.ts'));
      const memoryIndex = options.executableArgs.findIndex(arg => arg.endsWith('pi-package/extensions/memory.ts'));
      assert(budgetIndex < memoryIndex, 'Budget reservation must precede production reference preflight');
      assert.equal(options.timeoutMs, 180000);
      const models = JSON.parse(await readFile(join(options.environment.PI_CODING_AGENT_DIR, 'models.json'), 'utf8'));
      assert.equal(Object.keys(models.providers).length, 1);
    }
    await assert.rejects(configuration(root, []), /attempt/);
    await assert.rejects(configuration(root, ['--attempt=bad', '--timeout=1']), /timeout/);
    await assert.rejects(configuration(root, ['--attempt=bad', '--maxTokens=999']), /Unsupported/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('fingerprint preserves prompt metadata and hashes every declared runtime file without starting it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'productionTrial-fingerprint-'));
  try {
    const server = 'exec ./runner --model ./weights.bin\n';
    await writeFile(join(root, 'server.sh'), server);
    await writeFile(join(root, 'runner'), 'fixture executable bytes');
    await writeFile(join(root, 'weights.bin'), Buffer.from([0, 1, 255, 10]));
    await mkdir(join(root, '.cache'));
    await writeFile(join(root, '.cache', 'weights-1.gguf'), 'first shard');
    await writeFile(join(root, '.cache', 'weights-2.gguf'), 'second shard');
    const options = { runtime: root, executable: process.execPath, model: 'fixture/model', selected: { id: 'model' }, rawModels: '{"fixture":true}', executableArgs: ['--offline'], settings: { retry: { enabled: false } }, timeoutMs: 300000 };
    const metadata = await fingerprint(options, allTasks, botInstructions);
    assert.equal(metadata.promptsHash, 'ad1af2a903c9857af0af7a48454de10dbc1a46d7de3d2100d156bd05fbe5ac7a');
    assert.deepEqual(metadata.prompts, allTasks);
    assert.equal(metadata.instructions, botInstructions);
    assert.equal(metadata.server, server);
    assert.equal(metadata.serverHash, sha256(server));
    assert.equal(metadata.hashes[join(root, 'runner')], sha256('fixture executable bytes'));
    assert.equal(metadata.hashes[join(root, 'weights.bin')], sha256(Buffer.from([0, 1, 255, 10])));
    assert.equal(metadata.hashes[join(root, '.cache', 'weights-1.gguf')], sha256('first shard'));
    assert.equal(metadata.hashes[join(root, '.cache', 'weights-2.gguf')], sha256('second shard'));
    assert.equal(metadata.hashes['experiments/memory/productionTrial/cases.mjs'], '085bfc0c60cfdf53ff31697f98376738ec9485559297ff8b82ac03bc6bb074b5');
    assert.equal(metadata.hashes['experiments/memory/agentTrial/tasks.mjs'], sha256(await readFile(new URL('../agentTrial/tasks.mjs', import.meta.url))));
    for (const key of ['runtime', 'model', 'selected', 'executableArgs', 'settings', 'timeoutMs']) assert.deepEqual(metadata[key], options[key]);
    assert.equal(metadata.hashes['experiments/memory/productionTrial/budgetExtension.ts'], sha256(await readFile(new URL('./budgetExtension.ts', import.meta.url))));
    assert.equal(metadata.models, options.rawModels);
    assert.equal(metadata.piVersion, process.version);
    assert.match(metadata.commit, /^[0-9a-f]{40}$/);
    assert.equal(typeof metadata.gitStatus, 'string');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('fingerprint streams external GGUF shards and pins top-level runtime provenance', async () => {
  const root = await mkdtemp(join(tmpdir(), 'productionTrial-provenance-'));
  try {
    const runtime = join(root, 'runtime');
    const shared = join(root, 'shared weights');
    await mkdir(runtime);
    await mkdir(shared);
    const firstShard = join(shared, 'model-00001-of-00002.gguf');
    const secondShard = join(shared, 'model-00002-of-00002.gguf');
    await writeFile(firstShard, 'first external shard');
    await writeFile(secondShard, 'second external shard');
    await writeFile(join(shared, 'unrelated.bin'), 'not a GGUF');
    await mkdir(join(shared, 'directory.gguf'));
    const model = { id: 'fixture', maxTokens: 1024, samplingParams: { temperature: 0, seed: 42, parallel_tool_calls: false } };
    const models = { providers: { fixture: { baseUrl: 'http://127.0.0.1:18084/v1', models: [model] } } };
    const sources = {
      'models.json': JSON.stringify(models),
      'server.sh': 'exec ./runner --model "../shared weights/model-00001-of-00002.gguf"\n',
      'sourcesV2.json': '{"previouslyRecordedShardHash":"not trusted"}',
      'runtimeV2.sha256': 'fixture checksum manifest',
      'singleCallV2.patch': 'candidate patch',
      'singleCall.patch': 'retained rejected patch',
      'sources.json': 'retained rejected proof',
      'grammarRegressionV2.cpp': 'native fixture source',
      'report.md': 'runtime report',
      'verify.mjs': 'build verification source',
    };
    for (const [name, contents] of Object.entries(sources)) await writeFile(join(runtime, name), contents);
    await writeFile(join(runtime, 'runner'), 'fixture executable bytes');
    await writeFile(join(runtime, '.env'), 'excluded credential fixture');
    await writeFile(join(runtime, 'stdout.log'), 'excluded temporary output');
    await mkdir(join(runtime, 'nested'));
    await writeFile(join(runtime, 'nested', 'untracked.json'), 'not a top-level source');
    const options = await configuration(join(root, 'isolated'), ['--attempt=provenance', `--runtime=${runtime}`, `--pi=${process.execPath}`]);
    const metadata = await fingerprint(options, allTasks, botInstructions);
    for (const [name, contents] of Object.entries(sources)) assert.equal(metadata.hashes[join(runtime, name)], sha256(contents));
    assert.equal(metadata.hashes[firstShard], sha256('first external shard'));
    assert.equal(metadata.hashes[secondShard], sha256('second external shard'));
    assert.equal(metadata.hashes[join(runtime, 'runner')], sha256('fixture executable bytes'));
    for (const excluded of [join(shared, 'unrelated.bin'), join(shared, 'directory.gguf'), join(runtime, '.env'), join(runtime, 'stdout.log'), join(runtime, 'nested', 'untracked.json')]) assert.equal(Object.hasOwn(metadata.hashes, excluded), false);
    assert.deepEqual(metadata.selected, model);
    assert.equal(metadata.selected.samplingParams.parallel_tool_calls, false);
    assert.equal(metadata.models, sources['models.json']);
    await writeFile(secondShard, 'changed external shard');
    const changedShard = await fingerprint(options, allTasks, botInstructions);
    assert.deepEqual(changedShard.hashes, { ...metadata.hashes, [secondShard]: sha256('changed external shard') });
    await writeFile(join(runtime, 'singleCallV2.patch'), 'changed candidate patch');
    const changedPatch = await fingerprint(options, allTasks, botInstructions);
    assert.deepEqual(changedPatch.hashes, { ...changedShard.hashes, [join(runtime, 'singleCallV2.patch')]: sha256('changed candidate patch') });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('remote endpoints are rejected before Pi or application starts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'productionTrial-remote-'));
  try {
    const runtime = join(root, 'runtime');
    await mkdir(runtime);
    await writeFile(join(runtime, 'models.json'), JSON.stringify({ providers: { remote: { baseUrl: 'https://example.com/v1', models: [{ id: 'remote' }] } } }));
    await assert.rejects(configuration(root, ['--attempt=remote', `--runtime=${runtime}`]), /Local-only/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
