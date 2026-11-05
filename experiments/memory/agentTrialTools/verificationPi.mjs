import assert from 'node:assert/strict';
import { Check } from 'typebox/value';
import memoryTrialExtension from './extension.ts';
import { cosine, terms } from './runtimeCompat.mjs';

function verifyMath() {
  assert.deepEqual(terms('The COPPER copper, violet! café 123 and 我'), ['copper', 'violet', 'café', '123', '我']);
  assert.equal(cosine([1, 0], [0, 1]), 0);
  assert.equal(cosine([1, 0], [1, 0]), 1);
  assert.equal(cosine([0, 0], [1, 0]), 0);
  assert.throws(() => cosine([], []), /dimensions/);
  assert.throws(() => cosine([1], [1, 0]), /dimensions/);
}

const validParameters = {
  memoryWrite: { id: 'synthetic', text: 'Synthetic copper kettle.' },
  memorySearch: { query: 'copper' },
  memoryDelete: { id: 'synthetic' },
};

function verifySchema(tool) {
  assert.ok(tool.outputSchema);
  assert.equal(tool.parameters.additionalProperties, false);
  assert.ok(Check(tool.parameters, validParameters[tool.name]));
  assert.equal(Check(tool.parameters, {}), false);
  assert.equal(Check(tool.parameters, { ...validParameters[tool.name], owner: 'foreign' }), false);
  assert.equal(Check(tool.parameters, { ...validParameters[tool.name], bot: 'foreign' }), false);
  assert.equal(Check(tool.outputSchema, {}), false);
  assert.equal(Check(tool.outputSchema, { id: 'synthetic', deleted: 'true', memories: [null] }), false);
  if (tool.name !== 'memorySearch') assert.equal(Check(tool.parameters, { ...validParameters[tool.name], id: '../escape' }), false);
  verifyInvalidParameters(tool);
}

function verifyInvalidParameters(tool) {
  if (tool.name === 'memoryWrite') {
    for (const params of [{ id: 'synthetic', text: '' }, { id: 'synthetic', text: 'x'.repeat(8001) }, { ...validParameters.memoryWrite, scope: 'foreign' }]) {
      assert.equal(Check(tool.parameters, params), false);
    }
  }
  if (tool.name === 'memorySearch') {
    for (const query of ['', 'x'.repeat(2001), 123]) assert.equal(Check(tool.parameters, { query }), false);
  }
}

async function invokeTool(tools, name, params) {
  const tool = tools.find(tool => tool.name === name);
  assert.ok(Check(tool.parameters, params));
  const result = await tool.execute('synthetic-call', params);
  assert.ok(Check(tool.outputSchema, result.structuredContent));
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  assert.deepEqual(result.details, result.structuredContent);
  return result.structuredContent;
}

async function verifyOperations(tools) {
  const invoke = (name, params) => invokeTool(tools, name, params);
  const written = await invoke('memoryWrite', { id: 'synthetic', text: 'Synthetic copper kettle.' });
  assert.equal(written.author, 'verification-bot');
  assert.equal(written.scope, 'private');
  const found = await invoke('memorySearch', { query: 'copper' });
  assert.equal(found.memories[0].id, 'synthetic');
  assert.equal(found.memories[0].author, 'verification-bot');
  assert.equal('score' in found.memories[0], process.env.MEMORY_TRIAL_BACKEND !== 'file');
  const updated = await invoke('memoryWrite', { id: 'synthetic', text: 'Revised copper kettle.' });
  assert.equal(updated.createdAt, written.createdAt);
  assert.equal((await invoke('memorySearch', { query: 'copper' })).memories[0].text, updated.text);
  const global = await invoke('memoryWrite', { id: 'shared', text: 'Global copper policy.', scope: 'global' });
  assert.equal(global.scope, 'global');
  assert.equal((await invoke('memorySearch', { query: 'copper' })).memories.length, 2);
  assert.equal((await invoke('memoryDelete', { id: 'shared' })).scope, 'global');
  assert.equal((await invoke('memoryDelete', { id: 'synthetic' })).deleted, true);
  assert.equal((await invoke('memoryDelete', { id: 'synthetic' })).deleted, false);
  assert.deepEqual((await invoke('memorySearch', { query: 'copper' })).memories, []);
}

// Run with installed Pi, an isolated agent directory, and a synthetic memory root.
export default function verifyMemoryExtension(pi) {
  const tools = [];
  memoryTrialExtension({ ...pi, registerTool(tool) { tools.push(tool); pi.registerTool(tool); } });
  pi.on('session_start', async (_event, ctx) => {
    try {
      assert.deepEqual(tools.map(tool => tool.name), ['memoryWrite', 'memorySearch', 'memoryDelete']);
      assert.ok(tools.every(tool => pi.getAllTools().some(registered => registered.name === tool.name)));
      verifyMath();
      tools.forEach(verifySchema);
      await verifyOperations(tools);
      console.log(`PI_MEMORY_VERIFICATION_PASS backend=${process.env.MEMORY_TRIAL_BACKEND} tools=${tools.length} schemas=valid`);
    } catch (error) {
      console.error('PI_MEMORY_VERIFICATION_FAIL', error);
      process.exitCode = 1;
    } finally {
      ctx.shutdown();
    }
  });
}
