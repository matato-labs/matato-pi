import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeCorpus, applyMutations } from './corpus.mjs';
import { MemoryIndex, writeScopes, readScoped, lexicalScan, reciprocalRankFusion, cosine, promptCharacters } from './retrieval.mjs';
import { loadEmbedder } from './embeddings.mjs';
import { summarize } from './benchmark.mjs';

const fixtures = [
  { id: 'mine', scope: 'alpha', text: 'Copper key opens the workshop door.' },
  { id: 'shared', scope: 'global', text: 'Workshop safety requires gloves.' },
  { id: 'foreign', scope: 'beta', text: 'Copper key copper key copper key workshop door.' },
];

test('corpus is deterministic, held out, and contains real changes', () => {
  const corpus = makeCorpus(100);
  assert.deepEqual(corpus, makeCorpus(100));
  assert.equal(new Set(corpus.records.map(record => record.id)).size, 100);
  assert.equal(makeCorpus(1000).records.length, 1000);
  assert.throws(() => makeCorpus(2), /size/);
  assert(corpus.queries.every(query => corpus.records.every(record => record.text !== query.text)));

  const final = applyMutations(corpus.records, corpus.mutations);
  assert.equal(final.length, 99);
  assert.equal(final.find(record => record.id === 'alpha-theme').text, 'My editor theme preference is dark mode.');
  assert(!final.some(record => record.id === 'alpha-retired'));
  const scopes = new Map(final.map(record => [record.id, record.scope]));
  assert(corpus.queries.every(query => query.expected.every(id => ['global', query.bot].includes(scopes.get(id)))));
});

test('scoped files and lexical scan isolate bots before ranking', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'memory-scope-'));

  try {
    await writeScopes(directory, fixtures);
    const records = await readScoped(directory, 'alpha');
    assert.deepEqual(records.map(record => record.id), ['shared', 'mine']);
    assert.deepEqual(lexicalScan(records, 'copper key door', 1).map(record => record.id), ['mine']);
    assert.deepEqual(lexicalScan(records, 'submarine', 5), []);
    await assert.rejects(readScoped(directory, '../beta'), /Invalid/);
    assert.equal(promptCharacters(records), JSON.stringify(records).length);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('FTS, cosine, and RRF rank actual independent fixtures and filter foreign records', () => {
  const index = new MemoryIndex();

  try {
    fixtures.forEach((record, position) => index.upsert(record, position === 1 ? [0, 1] : [1, 0]));
    const lexical = index.fts('alpha', 'copper key door', 5);
    const vector = index.vector('alpha', [1, 0], 5);
    assert.deepEqual(lexical.map(record => record.id), ['mine']);
    assert.deepEqual(vector.map(record => record.id), ['mine', 'shared']);
    assert.equal(reciprocalRankFusion(lexical, vector, 5)[0].id, 'mine');
    assert.deepEqual(index.fts('alpha', 'submarine', 5), []);
    assert.deepEqual(index.fts('alpha', '" OR * : -', 5), []);
    assert.equal(index.vector('beta', [1, 0], 1)[0].id, 'foreign');
    assert.equal(cosine([1, 0], [0, 1]), 0);
    assert.equal(cosine([0, 0], [1, 1]), 0);
    assert.throws(() => cosine([1], [1, 2]), /dimensions/);
  } finally {
    index.close();
  }
});

test('updates remove stale text and vectors; scope moves and deletions reach both indexes', () => {
  const index = new MemoryIndex();

  try {
    index.upsert({ id: 'moving', scope: 'alpha', text: 'obsolete copper' }, [1, 0]);
    index.upsert({ id: 'moving', scope: 'beta', text: 'current silver' }, [0, 1]);
    assert.deepEqual(index.fts('alpha', 'copper silver', 5), []);
    assert.deepEqual(index.vector('alpha', [0, 1], 5), []);
    assert.deepEqual(index.fts('beta', 'copper', 5), []);
    assert.equal(index.fts('beta', 'silver', 5)[0].id, 'moving');
    assert.equal(index.vector('beta', [0, 1], 5)[0].score, 1);
    index.delete('moving');
    assert.deepEqual(index.fts('beta', 'silver', 5), []);
    assert.deepEqual(index.vector('beta', [0, 1], 5), []);
  } finally {
    index.close();
  }
});

test('failed transactions roll back the table and FTS together', () => {
  const index = new MemoryIndex();

  try {
    assert.throws(() => index.transaction(() => {
      index.upsert(fixtures[0], [1, 0]);
      throw new Error('synthetic failure');
    }), /synthetic failure/);
    assert.deepEqual(index.fts('alpha', 'copper', 5), []);
    assert.deepEqual(index.vector('alpha', [1, 0], 5), []);
  } finally {
    index.close();
  }
});

test('quality metrics distinguish rank, coverage, and no-answer false positives', () => {
  const traces = [
    { kind: 'exact', expected: ['a'], returnedIds: ['b', 'a'], recall: 1, reciprocalRank: 0.5 },
    { kind: 'exact', expected: ['c'], returnedIds: ['b'], recall: 0, reciprocalRank: 0 },
    { kind: 'unanswerable', expected: [], returnedIds: ['b'], recall: null, reciprocalRank: 0 },
    { kind: 'unanswerable', expected: [], returnedIds: [], recall: null, reciprocalRank: 0 },
  ];
  const metrics = summarize(traces, [1, 2, 3, 4], [10, 20, 30, 40], true);
  assert.equal(metrics.recallAtK, 0.5);
  assert.equal(metrics.mrrAtK, 0.25);
  assert.equal(metrics.noAnswerFalsePositiveRate, 0.5);
  assert.deepEqual(metrics.retrievalMs, { p50: 2, p95: 4, samples: 4 });
  const full = summarize(traces, [1], [10], false);
  assert.equal(full.mrrAtK, null);
  assert.equal(full.recallAtK, null);
  assert.equal(full.contextCoverageRecall, 0.5);
});

test('real local MiniLM ranks a held-out paraphrase; never substitutes fake semantic vectors', {
  skip: process.env.MEMORY_TEST_EMBEDDINGS !== '1' ? 'Enable with MEMORY_TEST_EMBEDDINGS=1; model assets required' : false,
}, async () => {
  const embedder = await loadEmbedder();
  const index = new MemoryIndex();

  try {
    const records = [
      { id: 'pet', scope: 'alpha', text: 'My rescue cat is called Juniper.' },
      { id: 'finance', scope: 'global', text: 'The quarterly accounting report includes total revenue.' },
      { id: 'foreign-pet', scope: 'beta', text: 'The name of my adopted feline is Willow.' },
    ];
    const vectors = await embedder.embed(records.map(record => record.text));
    records.forEach((record, position) => index.upsert(record, vectors[position]));
    const [query] = await embedder.embed(['What is the name of the feline I adopted?']);
    const ranking = index.vector('alpha', query, 2);
    assert.equal(query.length, 384);
    assert.equal(ranking[0].id, 'pet');
    assert(!ranking.some(record => record.id === 'foreign-pet'));
  } finally {
    index.close();
    await embedder.dispose();
  }
});
