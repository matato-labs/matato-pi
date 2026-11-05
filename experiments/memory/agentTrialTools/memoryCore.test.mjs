import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configFromEnv, createMemoryStore } from './memoryCore.mjs';
import { nodeEmbedder } from './embedBridge.mjs';

const fakeEmbedder = async () => ({
  embed: async texts => texts.map(text => [Number(text.includes('copper')), Number(text.includes('violet')), 0.1]),
  dispose: async () => {},
});

for (const backend of ['file', 'fts', 'vector']) {
  test(`${backend}: owner/global isolation, invariant ranking, updates, deletion and persistence`, async t => {
    const root = mkdtempSync(join(tmpdir(), 'memory-tools-'));
    const stores = [];
    t.after(async () => { for (const store of stores) await store.close(); rmSync(root, { recursive: true, force: true }); });
    const open = (owner, trial = 'synthetic') => {
      const store = createMemoryStore({ root, trial, backend, owner }, fakeEmbedder);
      stores.push(store);
      return store;
    };
    const alpha = open('alpha');
    const beta = open('beta');
    await alpha.write({ id: 'private', text: 'copper violet' });
    await alpha.write({ id: 'shared', text: 'copper public policy', scope: 'global' });
    await beta.write({ id: 'private', text: 'copper beta secret' });
    const before = await alpha.search({ query: 'copper violet' });
    assert.equal(before.length, 2);
    assert.equal(before.find(row => row.id === 'private').author, 'alpha');
    assert.equal(before.find(row => row.id === 'private').scope, 'private');
    assert.ok(before.every(row => !row.text.includes('beta')));
    for (let index = 0; index < 24; index++) await beta.write({ id: `foreign-${index}`, text: 'copper violet '.repeat(index + 1) });
    assert.deepEqual(await alpha.search({ query: 'copper violet' }), before);
    assert.equal((await beta.search({ query: 'copper' })).find(row => row.id === 'shared').author, 'alpha');
    await assert.rejects(beta.write({ id: 'shared', text: 'overwrite', scope: 'global' }), /author/);
    assert.throws(() => beta.remove({ id: 'shared' }), /author/);
    await alpha.write({ id: 'private', text: 'violet revised' });
    const revised = await alpha.search({ query: 'violet' });
    assert.equal(revised.find(row => row.id === 'private').text, 'violet revised');
    assert.equal(revised.find(row => row.id === 'private').createdAt, before.find(row => row.id === 'private').createdAt);
    assert.equal((await open('alpha').search({ query: 'violet' })).find(row => row.id === 'private').text, 'violet revised');
    assert.deepEqual(await open('alpha', 'different').search({ query: 'violet' }), []);
    assert.equal(alpha.remove({ id: 'private' }).deleted, true);
    assert.equal(alpha.remove({ id: 'private' }).deleted, false);
    assert.equal(alpha.remove({ id: 'shared' }).deleted, true);
    assert.deepEqual(await alpha.search({ query: 'copper violet' }), []);
    assert.ok((await beta.search({ query: 'beta secret' })).some(row => row.id === 'private'));
    for (let index = 0; index < 8; index++) await alpha.write({ id: `visible-${index}`, text: 'copper' });
    assert.equal((await alpha.search({ query: 'copper' })).length, backend === 'file' ? 8 : 5);
  });

  test(`${backend}: reject invalid inputs and foreign selectors`, async t => {
    const root = mkdtempSync(join(tmpdir(), 'memory-validation-'));
    const store = createMemoryStore({ root, trial: 'synthetic', backend, owner: 'alpha' }, fakeEmbedder);
    t.after(async () => { await store.close(); rmSync(root, { recursive: true, force: true }); });
    for (const id of ['', '../escape', '/absolute', 'a.b', 'a'.repeat(129), null]) {
      await assert.rejects(store.write({ id, text: 'test' }), /id/);
      assert.throws(() => store.remove({ id }), /id/);
    }
    for (const text of ['', '  ', null, 'a'.repeat(8001), 'null\0text']) await assert.rejects(store.write({ id: 'valid', text }), /text/);
    await assert.rejects(store.write({ id: 'valid', text: 'test', scope: 'beta' }), /parameters/);
    await assert.rejects(store.write({ id: 'valid', text: 'test', owner: 'beta' }), /parameters/);
    await assert.rejects(store.search({ query: 'test', bot: 'beta' }), /query/);
    await assert.rejects(store.search({ query: '' }), /query/);
    assert.throws(() => store.remove({ id: 'valid', owner: 'beta' }), /parameters/);
  });
}

test('trusted configuration rejects missing identities, traversal, invalid backend and symlinks', t => {
  const root = mkdtempSync(join(tmpdir(), 'memory-config-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { MATATO_PI_AGENT_ID: 'bot-123', MEMORY_TRIAL_NAMESPACE: 'synthetic', MEMORY_TRIAL_BACKEND: 'file', MEMORY_TRIAL_ROOT: root };
  assert.equal(configFromEnv(env).owner, 'bot-123');
  for (const key of Object.keys(env)) assert.throws(() => configFromEnv({ ...env, [key]: undefined }));
  for (const owner of ['../beta', '.', '/beta', '', 'global/beta']) assert.throws(() => configFromEnv({ ...env, MATATO_PI_AGENT_ID: owner }));
  for (const path of ['/', 'relative', `${root}/../escape`, 'bad\0path']) assert.throws(() => configFromEnv({ ...env, MEMORY_TRIAL_ROOT: path }));
  symlinkSync(root, join(root, 'alias'));
  assert.throws(() => configFromEnv({ ...env, MEMORY_TRIAL_ROOT: join(root, 'alias') }), /symlink/);
});

test('Node embedding bridge uses cached MiniLM and survives a rejected request', async t => {
  const embedder = nodeEmbedder();
  t.after(() => embedder.dispose());
  const [copper, violet] = await embedder.embed(['Copper kettle maintenance.', 'Violet flowers bloom.']);
  assert.equal(copper.length, 384);
  assert.equal(violet.length, 384);
  assert.ok(copper.every(Number.isFinite));
  assert.ok(Math.abs(Math.hypot(...copper) - 1) < 0.001);
  assert.notDeepEqual(copper, violet);
  await assert.rejects(embedder.embed(null), /Local memory embedding failed/);
  const [again] = await embedder.embed(['Copper kettle maintenance.', 'Violet flowers bloom.']);
  assert.deepEqual(again, copper);
  await embedder.dispose();
  await assert.rejects(embedder.embed(['After shutdown']), /worker failed/);
});

test('Node embedding bridge rejects pending work on shutdown', async t => {
  const embedder = nodeEmbedder();
  t.after(() => embedder.dispose());
  const rejected = assert.rejects(embedder.embed(['Pending request']), /worker failed/);
  await embedder.dispose();
  await rejected;
});

test('Node embedding bridge rejects when Node cannot start', async t => {
  const previousPath = process.env.PATH;
  let embedder;
  try {
    process.env.PATH = '';
    embedder = nodeEmbedder();
  } finally {
    if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
  }
  t.after(() => embedder.dispose());
  await assert.rejects(embedder.embed(['No executable']), /worker failed/);
});

test('vector loads the existing local MiniLM lazily and offline', async t => {
  const root = mkdtempSync(join(tmpdir(), 'memory-minilm-'));
  const previous = process.env.MEMORY_OFFLINE;
  const store = createMemoryStore({ root, trial: 'synthetic', backend: 'vector', owner: 'alpha' });
  t.after(async () => {
    await store.close();
    if (previous === undefined) delete process.env.MEMORY_OFFLINE; else process.env.MEMORY_OFFLINE = previous;
    rmSync(root, { recursive: true, force: true });
  });
  await store.write({ id: 'local', text: 'Synthetic copper kettle maintenance schedule.' });
  assert.equal(process.env.MEMORY_OFFLINE, '1');
  const results = await store.search({ query: 'copper kettle' });
  assert.equal(results[0].id, 'local');
  assert.ok(Number.isFinite(results[0].score));
});
