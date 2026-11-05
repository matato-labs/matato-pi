# Local synthetic memory retrieval benchmark

## Boundary

This experiment compares retrieval primitives. It does **not** implement or benchmark Matato memory or Quick Note. It performs no generation, agent runs, external inference, or LLM tool calls. It makes no claims about answer correctness, token cost, or application latency.

All changes are under `experiments/memory/`. Production code, root dependency files, README files, and Notion are untouched. Only public npm packages and public model assets were downloaded. Record text passes to local CPU inference after model initialization. Remote model loading is disabled before fixture inference. The recorded verification run used `MEMORY_OFFLINE=1` with cached assets. This is library-level offline configuration, not an OS network sandbox.

## Files and commands

Use Node 26. Recorded runtime: Node v26.12.0, SQLite 3.54.0, Linux x64, Intel Core i7-7700K CPU @ 4.20GHz.

From the repository root:

```sh
cd experiments/memory
npm ci
npm run check
npm test
# First online run downloads public model assets only, then performs local inference.
npm run benchmark
# Repeat without remote model loading, with the real embedding integration test enabled.
MEMORY_OFFLINE=1 MEMORY_TEST_EMBEDDINGS=1 npm test
MEMORY_OFFLINE=1 npm run benchmark
```

`npm test` runs six tests without model assets and explicitly skips the seventh. Set `MEMORY_TEST_EMBEDDINGS=1` to require the real model test. That test fails, rather than substitutes a fake vector, if assets are unavailable. `MEMORY_OFFLINE=1` requires the populated local cache. Without it, the loader may download missing public assets. The benchmark records initialization failure and still runs the three non-vector methods if the model cannot load. It marks vector and hybrid unavailable. No hashing or synonym embedding substitute exists.

The installation used `npm install --prefix experiments/memory --save-exact @huggingface/transformers`. The committed local lockfile pins transformers 4.3.2 and its dependency tree. Installed ONNX CPU bindings worked with Node 26. npm reported zero vulnerabilities at installation. It also warned about two dependency install scripts not covered by its allowScripts policy; no policy change was needed on this machine. Other systems may need their usual local ONNX setup.

`corpus.mjs` defines deterministic records, queries, and mutations. `retrieval.mjs` implements the primitives. `embeddings.mjs` loads the local model. `benchmark.mjs` writes `results.json`. `memory.test.mjs` verifies behavior. `verification.log` contains the final syntax checks, seven passing tests, and both complete benchmark runs. `.gitignore` excludes `node_modules/`, `.cache/`, and `generated/`.

The benchmark rebuilds only `generated/100/` and `generated/1000/`. These contain scoped JSONL files and disposable SQLite databases. Do not put user data there. No environment variables or application databases are read.

## Workload and retrieval definitions

Each corpus starts with 100 or 1000 records. The first 20 contain synthetic facts and distractors; the rest are deterministic archive filler. Scopes are bot-private `alpha`, bot-private `beta`, and shared `global`. Every method selects only the query bot and global scope **before** top-k selection. Foreign-bot records deliberately share exact phrases with private facts.

Sixteen predeclared queries cover four exact lookups, four paraphrases, two conflicting bot/global preferences, one updated preference, one second-bot lookup, and four unanswerable questions. The unanswerable set includes a deleted record, a foreign-only record, and two absent facts. Query strings and relevance labels are not stored or embedded as records. Queries were defined before measuring results; no training or threshold tuning uses them. They are hand-written synthetic evaluation queries, not an independent real-user dataset.

Before retrieval, the experiment changes `alpha-theme` from light mode to dark mode and deletes `alpha-retired`. Final corpus sizes are 99 and 999. Lexical and vector SQLite indexes receive real upserts/deletes. The file methods read a rewritten final snapshot. Assertions reject stale text, deleted records, and foreign scopes in every measured result. Tests also move a record between bot scopes and verify transaction rollback.

The methods are:

- `fullScopedFile`: read and parse both complete scoped JSONL files for each operation. Return all scoped records without ranking or truncation. This is a whole-context baseline, not a top-k retriever. Report context coverage; Recall@5 and MRR@5 are not applicable.
- `jsonlLexical`: read the same two JSONL files on every operation. Rank by count of distinct matching query terms. Use Unicode word extraction, lowercase, a fixed small stopword list, and ID tie-breaks. No stemming or synonym expansion.
- `sqliteFts5`: built-in `node:sqlite` FTS5, default `unicode61` tokenizer, OR of quoted query terms, BM25 ordering, and ID tie-breaks. Scope columns are not token-indexed. Term extraction uses the same helper as the JSONL scan; tokenizer behavior is not fully identical.
- `vectorCosine`: one SQLite `memories` table holds text, scope, and float32 vector BLOBs. Read scoped rows and compute exact cosine similarity in JavaScript. This is a linear scan, not ANN, sqlite-vec, or a vector service. The separate FTS5 virtual table is only for the lexical methods.
- `hybridRrf`: fuse the top 20 FTS and top 20 vector candidates with `1 / (60 + rank)`, then select top five. No learned weights or bot-preference rule.

The model is `Xenova/all-MiniLM-L6-v2`, q8 quantized ONNX, CPU only, mean pooling, normalized 384-dimensional output. Record ingestion batches contain at most 32 texts. Each vector/hybrid retrieval embeds its query again; there is no query-vector cache. Tiny orthogonal vectors appear only in mathematical unit tests, never as semantic benchmark substitutes.

All top-k methods use k=5. Ties use ID order. Missing results remain missing. Recall@5 is relevant IDs retrieved divided by expected IDs; MRR@5 is reciprocal rank of the first relevant ID, zero for a miss. The twelve answerable queries each have one expected ID. Global defaults are visible, but only the private preference counts as relevant for conflict queries. Retrieval does not remove conflicting defaults or resolve their meaning.

The no-answer false-positive rate means **nonempty retrieval on a question with no relevant record**. It is not a generated false-answer rate. No similarity threshold or abstention policy is implemented. Vector and hybrid consequently always return candidates when the scoped corpus is nonempty. Full-file context also remains nonempty.

Prompt character count is the length of JSON serialization of returned `{id, scope, text}` objects. It excludes scores, vectors, system prompts, and query text. Counts are JavaScript UTF-16 code units, not exact tokens. An empty context serializes to `[]`, which has length two. Full-context counts do not assume a model can use that context correctly or that it fits any context window.

## Recorded results

`results.json` is the machine-readable source. It includes per-query relevance labels and returned IDs for ranked methods; full-file traces include returned count and relevant IDs instead of duplicating the whole corpus. It also includes per-kind metrics, storage costs, model footprint, settings, and environment. Recorded timestamp: `2026-11-05T10:26:14.819Z`.

| Initial records | Primitive | Recall@5 | MRR@5 | No-answer nonempty rate | Retrieval p50 / p95 ms | Mean context characters |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 100 | Full scoped file | n/a | n/a | 100% | 0.068 / 0.154 | 7,252.75 |
| 100 | JSONL lexical | 58.33% | 0.5833 | 0% | 0.223 / 0.463 | 59.38 |
| 100 | SQLite FTS5 | 58.33% | 0.5833 | 0% | 0.147 / 0.242 | 59.38 |
| 100 | Vector cosine | 100% | 0.9583 | 100% | 2.279 / 3.037 | 501.19 |
| 100 | Hybrid RRF | 100% | 0.9583 | 100% | 2.439 / 2.957 | 500.94 |
| 1000 | Full scoped file | n/a | n/a | 100% | 0.365 / 0.621 | 75,950.50 |
| 1000 | JSONL lexical | 58.33% | 0.5833 | 0% | 1.694 / 2.003 | 59.38 |
| 1000 | SQLite FTS5 | 58.33% | 0.5833 | 0% | 0.153 / 0.267 | 59.38 |
| 1000 | Vector cosine | 100% | 0.9583 | 100% | 4.900 / 8.291 | 511.94 |
| 1000 | Hybrid RRF | 100% | 0.9583 | 100% | 5.280 / 9.564 | 511.69 |

Full-file context coverage is 100%. Every method passed all returned-record scope and mutation assertions: zero unauthorized returned records across 480 measured retrieval operations. This does not establish ranking isolation: FTS5 BM25 uses whole-index statistics even when SQL filters returned rows by scope. The independent reviewer changed only beta records and observed alpha's ranking reverse. Production scoped ranking needs statistics computed from the authorized corpus; the prototype does not provide that guarantee. Each method/size has 48 timing samples: 16 queries repeated three times. Accuracy uses the first repetition, not 48 independent queries. Timings use `performance.now()`, exclude serialization for prompt counting, include file read/parse where applicable, and include query tokenization and inference for vector/hybrid. Database/model initialization and record ingestion are separate. There are no LLM/tool-call estimates.

Both corpus sizes have identical relevance metrics. Both lexical methods found every exact lookup but missed all four paraphrases and the morning-drink conflict. Both semantic methods found all paraphrases. Vector ranked the global morning drink above the bot preference. Hybrid fixed that conflict but put the language paraphrase at rank two. Aggregate MRR is equal, so these results do not establish hybrid superiority.

### Ingestion, mutation, and footprint

All times below are measured milliseconds. SQLite uses its default journaling/synchronization settings; durable local filesystem commits make these costs much larger than read timings. Costs are measured sequentially, not in isolated processes.

| Initial records | Initial scoped file write | Final file rewrite | SQLite schema + table/FTS ingestion | Initial embedding + vector storage | SQLite update + delete | Updated embedding + vector storage |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 0.626 | 0.456 | 1077.051 | 1118.111 | 276.581 | 232.540 |
| 1000 | 1.389 | 1.875 | 1657.495 | 9254.600 | 221.398 | 221.407 |

Initial embeddings include the subsequently deleted record and the old preference. The updated preference is embedded again after mutation. Embedding/storage figures include local inference and SQLite commits, not inference alone. File rewrite costs rewrite all three scope files, not an append-only event log. SQLite schema/table/FTS costs are combined, not separately attributed. Hybrid uses the same two indexes and has no extra ingestion stage.

| Initial records | Final scoped JSONL bytes | Combined SQLite table + FTS + vector bytes |
| ---: | ---: | ---: |
| 100 | 10,780 | 270,336 |
| 1000 | 113,461 | 2,314,240 |

Cached model assets occupy 23,685,047 bytes. The quantized ONNX file occupies 22,972,370 bytes. The installed dependency directory occupies 758,257,924 bytes, including the ONNX distribution's unused GPU-provider binaries; inference uses CPU. These figures are disk footprint, not resident RAM. The recorded warm-cache model initialization took 208.456 ms. An earlier first download/init check took about 6089.860 ms; this is observational, not a controlled cold-start benchmark.

The local lockfile pins library versions, but the model repository's default revision is not pinned by commit. Preserve the cache to repeat exactly. These SHA-256 values identify the observed assets:

```text
7135149f7cffa1a573466c6e4d8423ed73b62fd2332c575bf738a0d033f70df7  config.json
9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3  tokenizer_config.json
da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0  tokenizer.json
afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1  onnx/model_quantized.onnx
```

## Verification and limits

The final `verification.log` records passing syntax checks, seven passing tests with no skipped tests, and all ten method/size runs. Tests cover deterministic corpus construction, held-out query strings, file scope isolation, actual FTS ranking on independent fixtures, mathematical vector ranking, hybrid ordering, scope changes, updates, deletions, rollback, metric arithmetic, and actual MiniLM paraphrase ranking on separate fixtures. This implementation sub-agent ran the verification itself. The benchmark itself verifies scope and mutation invariants on every operation.

An independent review reran `npm run check` and `MEMORY_OFFLINE=1 MEMORY_TEST_EMBEDDINGS=1 npm test`: both passed, with seven tests and no skips. Recalculated metrics matched `results.json`, including 480 recorded operations. The reviewer found no research blocker, but identified the FTS ranking-statistics limitation above. The reviewer did not rerun the benchmark or verify OS network isolation or production authorization.

No requested method was unavailable on this machine. No root checks were run because no root application code or dependency files changed. There was no browser test because this experiment has no UI.

The workload has only sixteen hand-written queries and highly repetitive filler. It deliberately illustrates lexical/paraphrase differences and cannot estimate production accuracy. Its no-answer questions lack incidental lexical overlap, so zero lexical false positives are not a general abstention guarantee. There are no multilingual stress tests, long-text truncation tests, adversarial instructions, concurrent writes, crash recovery, ANN scaling, large real corpora, generated answers, or downstream preference resolution. Tests establish deterministic fixture behavior, not application authorization policy.

Retrieval runs in fixed method order in one process on warm filesystem/model caches. No cache flushing, randomized trials, load isolation, or confidence intervals are provided. SQLite has a combined database rather than separate per-method storage measurements. The corpus is synthetic and small; CPU load, filesystem, dependency versions, and model assets can change timing. Do not infer production performance, security, or product equivalence from these results.
