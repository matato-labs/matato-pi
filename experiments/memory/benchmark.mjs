import assert from 'node:assert/strict';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { cpus, platform, arch } from 'node:os';
import { makeCorpus, applyMutations } from './corpus.mjs';
import { loadEmbedder, directoryBytes } from './embeddings.mjs';
import { MemoryIndex, writeScopes, readScoped, lexicalScan, visible, reciprocalRankFusion, promptCharacters } from './retrieval.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const k = 5;
const candidateLimit = 20;
const repetitions = 3;
const sizes = [100, 1000];

function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)];
}

function average(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function quality(queries, ranked) {
  const answerable = queries.filter(query => query.expected.length);
  const noAnswer = queries.filter(query => !query.expected.length);

  return {
    answerableQueries: answerable.length,
    recallAtK: ranked ? average(answerable.map(query => query.recall)) : null,
    mrrAtK: ranked ? average(answerable.map(query => query.reciprocalRank)) : null,
    contextCoverageRecall: average(answerable.map(query => query.recall)),
    noAnswerQueries: noAnswer.length,
    noAnswerFalsePositiveRate: noAnswer.length ? average(noAnswer.map(query => Number(query.returnedIds.length > 0))) : null,
  };
}

export function summarize(traces, timings, characters, ranked) {
  const byKind = {};

  for (const kind of new Set(traces.map(trace => trace.kind))) {
    const subset = traces.filter(trace => trace.kind === kind);
    byKind[kind] = subset[0].expected.length ? {
      recallAtK: ranked ? average(subset.map(trace => trace.recall)) : null,
      mrrAtK: ranked ? average(subset.map(trace => trace.reciprocalRank)) : null,
      contextCoverageRecall: average(subset.map(trace => trace.recall)),
    } : { noAnswerFalsePositiveRate: average(subset.map(trace => Number(trace.returnedIds.length > 0))) };
  }

  return {
    ranked,
    ...quality(traces, ranked),
    retrievalMs: { p50: percentile(timings, 0.5), p95: percentile(timings, 0.95), samples: timings.length },
    promptCharacters: { mean: average(characters), p50: percentile(characters, 0.5), p95: percentile(characters, 0.95) },
    scopeLeakCount: 0,
    byKind,
    queries: traces.map(({ returnedIds, ...trace }) => ranked ? { ...trace, returnedIds } : {
      ...trace,
      returnedCount: returnedIds.length,
      returnedRelevantIds: returnedIds.filter(id => trace.expected.includes(id)),
    }),
  };
}

function traceQuery(query, records) {
  const returnedIds = records.map(record => record.id);
  const firstRelevant = returnedIds.findIndex(id => query.expected.includes(id));
  return {
    ...query,
    returnedIds,
    recall: query.expected.length ? query.expected.filter(id => returnedIds.includes(id)).length / query.expected.length : null,
    reciprocalRank: firstRelevant < 0 ? 0 : 1 / (firstRelevant + 1),
    promptCharacters: promptCharacters(records),
  };
}

async function measureQueries(context, queries, { samples, repetition }) {
  const { method } = context;
  for (const query of queries) {
    const start = performance.now();
    const records = await retrieve(context, query);
    samples.timings.push(performance.now() - start);
    assert(records.every(record => visible(record, query.bot)), `${method}: scope leak`);
    assert(records.every(record => record.id !== 'alpha-retired'), `${method}: deleted record leak`);
    assert(records.every(record => record.id !== 'alpha-theme' || record.text.includes('dark mode')), `${method}: stale update`);
    samples.characters.push(promptCharacters(records));
    if (repetition === 0) samples.traces.push(traceQuery(query, records));
  }
}

async function measure(context, corpus) {
  const timings = [];
  const characters = [];
  const traces = [];

  for (let repetition = 0; repetition < repetitions; repetition += 1) {
    await measureQueries(context, corpus.queries, { samples: { timings, characters, traces }, repetition });
  }

  return summarize(traces, timings, characters, context.method !== 'fullScopedFile');
}

async function retrieve({ method, directory, index, embedder }, query) {
  if (method === 'fullScopedFile') return readScoped(directory, query.bot);
  if (method === 'jsonlLexical') return lexicalScan(await readScoped(directory, query.bot), query.text, k);
  if (method === 'sqliteFts5') return index.fts(query.bot, query.text, k);

  const [vector] = await embedder.embed([query.text]);
  if (method === 'vectorCosine') return index.vector(query.bot, vector, k);

  return reciprocalRankFusion(index.fts(query.bot, query.text, candidateLimit), index.vector(query.bot, vector, candidateLimit), k);
}

async function addEmbeddings(index, records, embedder) {
  for (let offset = 0; offset < records.length; offset += 32) {
    const batch = records.slice(offset, offset + 32);
    const vectors = await embedder.embed(batch.map(record => record.text));
    index.transaction(() => batch.forEach((record, position) => index.setVector(record.id, vectors[position])));
  }
}

async function runSize(size, embedder) {
  const corpus = makeCorpus(size);
  const finalRecords = applyMutations(corpus.records, corpus.mutations);
  const directory = join(root, 'generated', String(size));
  await rm(directory, { recursive: true, force: true });
  await mkdir(directory, { recursive: true });
  const costs = {};
  let start = performance.now();
  await writeScopes(directory, corpus.records);
  costs.initialFileWriteMs = performance.now() - start;
  start = performance.now();
  await writeScopes(directory, finalRecords);
  costs.mutationFileRewriteMs = performance.now() - start;
  const dbPath = join(directory, 'memory.sqlite');
  start = performance.now();
  const index = new MemoryIndex(dbPath);
  index.transaction(() => corpus.records.forEach(record => index.upsert(record)));
  costs.sqliteSchemaAndFtsIngestMs = performance.now() - start;

  try {
    if (embedder) {
      start = performance.now();
      await addEmbeddings(index, corpus.records, embedder);
      costs.initialEmbeddingAndVectorStorageMs = performance.now() - start;
    }

    start = performance.now();
    const replacement = corpus.mutations.find(mutation => mutation.type === 'upsert').record;
    index.transaction(() => {
      index.upsert(replacement);
      index.delete('alpha-retired');
    });
    costs.sqliteMutationMs = performance.now() - start;

    if (embedder) {
      start = performance.now();
      await addEmbeddings(index, [replacement], embedder);
      costs.mutationEmbeddingAndVectorStorageMs = performance.now() - start;
    }

    const methods = {};
    const available = ['fullScopedFile', 'jsonlLexical', 'sqliteFts5'];
    if (embedder) available.push('vectorCosine', 'hybridRrf');

    for (const method of available) {
      console.log(`size=${size} method=${method}`);
      methods[method] = await measure({ method, directory, index, embedder }, corpus);
    }

    const fileBytes = await Promise.all(['global', 'alpha', 'beta'].map(scope => stat(join(directory, `${scope}.jsonl`))));
    return {
      initialRecords: size,
      finalRecords: finalRecords.length,
      queries: corpus.queries.length,
      ingestion: costs,
      storage: { scopedJsonlBytes: fileBytes.reduce((sum, file) => sum + file.size, 0), sqliteCombinedBytes: (await stat(dbPath)).size },
      methods,
    };
  } finally {
    index.close();
  }
}

async function main() {
  let embedder;
  let embeddingFailure = null;

  try {
    embedder = await loadEmbedder();
    await embedder.embed(['Warm up local inference.']);
  } catch (error) {
    if (embedder) await embedder.dispose();
    embedder = null;
    embeddingFailure = `${error.name}: ${error.message}`;
    console.error(`Semantic embedding unavailable: ${embeddingFailure}`);
  }

  const results = {
    generatedAt: new Date().toISOString(),
    environment: { node: process.version, sqlite: sqliteVersion(), platform: platform(), arch: arch(), cpu: cpus()[0]?.model },
    settings: { sizes, k, candidateLimit, rrfConstant: 60, repetitions, inference: 'local CPU only', promptUnit: 'JavaScript UTF-16 characters, not tokens' },
    embeddings: embedder ? {
      available: true, model: embedder.model, dtype: embedder.dtype, dimensions: 384,
      initializationMs: embedder.initializationMs, modelCacheBytes: embedder.cacheBytes,
      dependencyDirectoryBytes: await directoryBytes(join(root, 'node_modules')),
    } : { available: false, error: embeddingFailure, unavailableMethods: ['vectorCosine', 'hybridRrf'] },
    corpora: [],
  };

  try {
    for (const size of sizes) results.corpora.push(await runSize(size, embedder));
    await writeFile(join(root, 'results.json'), `${JSON.stringify(results, null, 2)}\n`);
  } finally {
    if (embedder) await embedder.dispose();
  }
}

function sqliteVersion() {
  const index = new MemoryIndex();
  const version = index.db.prepare('SELECT sqlite_version() AS version').get().version;
  index.close();
  return version;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
