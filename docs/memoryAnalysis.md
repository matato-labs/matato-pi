# Local memory analysis

## Scope and status

Latest status: draft PR [#43](https://github.com/LeonFelipeCordero/matato-pi/pull/43) has a tested SQLite candidate, but the first production bot runs failed acceptance. The 1.7B control passed 12/24; 7B scored 15/24 diagnostically and exposed a broken three-call fence. Latest candidate `200b9c7` failed acceptance: 1.7B 15/24 and derivative-runtime 7B 21/24. Both completed all cases within the three-call budget. Both passed JSON format 2/2; values passed 0/2 and 1/2 respectively. The runtime defect is corrected, but paraphrase retrieval and unrequested private storage remain unresolved. See `experiments/memory/productionTrial/recoveryRunReport.md`. Earlier 12/24, 15/24, 16/24 and budget-invalid 20/24 results remain preserved. There is no all-pass or readiness claim. The earlier application-bot trial did not establish a backend winner; its failures motivated safer tool contracts and current-task sharing permission rather than selecting vectors from retrieval accuracy alone.

Use synthetic data only. Storage and inference must run locally inside this project. Public package/model downloads are setup, not remote inference. No application databases, real transcripts, or credentials belong in the benchmark.

A bot can read its own private memory and global memory. It cannot read another bot's private memory through memory tools. Global means shared across bots in this application instance, not across installations or users.

This is research, not a production memory implementation. The reproducible retrieval experiment lives in `experiments/memory/`; its report must distinguish measured results from untested designs. No migration or production configuration change is required for this experiment.

## Options from the Notion page

### Single file with records

A JSONL file gives a small baseline: each record has an ID, scope, owner, content, and provenance. Compare reading all authorized records with a scoped lexical scan. The former returns much more context; the latter can miss paraphrases. Neither requires a model.

A shared file is not a confidentiality boundary for bots with filesystem tools. Updates, deletion, concurrent writers, and indexes require more work than a first append-only prototype suggests.

### Memory as Matato

The inspected Matato implementation uses Bun SQLite and Drizzle. Rooms, topics, items, and two relationship tables store keywords and focused summaries. Retrieval lists rooms and retrieves items from selected topic IDs. It does not rank by embeddings. Topic lookup currently loads all topics before filtering. Block creation is transactional.

Reuse the transactional writes and hierarchy only if navigation improves measured retrieval. Do not import the application: it includes a separate agent runtime, web application, workers, and telemetry. Its default database contains real application data; experiments must never open it.

Source root: `/home/leon/workspace/projects/matato`.

- `src/storage/schema.ts:366–432`: memory schema, no bot ownership or visibility.
- `src/storage/memoryBlock.ts:175–267`: transactional block writes.
- `src/storage/memoryTopicStore.ts:94`: topic lookup.
- `src/storage/memoryItemStore.ts:194`: topic-based item retrieval.
- `src/agent/matatoAgentTools.ts:91–185`: agent navigation tools.
- `src/storage/database.ts:38–92`: database initialization and isolation override.

### Memory as Quick Note

Quick Note stores notes, rooms, topics, and per-topic note summaries in Convex. Its lexical search merges title and content search results. Its `semanticSearch` asks an OpenAI model to choose rooms, then topics, then collects notes. The returned scores are positional, not embedding similarity.

Ingestion also schedules grammar correction, titles, metadata, summaries, and matching. A fair end-to-end experiment must include those costs and any content changes. Prepared summaries alone do not measure ingestion quality or cost.

The application is not local-only as configured: it uses Convex, GitHub authentication, and OpenAI. Reimplementing selected ideas with a local model would be a new port, not a benchmark of the existing application.

Source root: `/home/leon/workspace/projects/quick-note`.

- `convex/schema.ts:20–96`: notes, ownership, hierarchy, and summaries.
- `convex/note.ts:32–99,185–226`: lexical search and enrichment scheduling.
- `convex/search.ts:49–289`: LLM routing and position-based scores.
- `convex/agents/model.ts`: external model configuration.
- `convex/lib/guards.ts:8–35`: user ownership checks.
- `convex/agents/grammarAgent.ts:23–79`: stored-content correction.

### Matato with embeddings

This is a new design, not the inspected Matato implementation. It could embed items, topic summaries, or both. Each choice changes what is searched and what can be missed. Private and global summaries must remain separate; filtering only the final notes is too late.

Do not add hierarchy, summary generation, and embedding retrieval together before a flat baseline demonstrates a gap. Without a tested local routing/enrichment model, hierarchy quality and end-to-end model costs remain unmeasured.

### Single-table embeddings

Use scoped records in SQLite with a local embedding model and exact cosine search as a starting point. At small corpus sizes, this avoids a separate vector service. Measure query embedding time as part of retrieval, plus cold startup, ingestion, model size, and returned context.

Embedding similarity does not establish truth, freshness, or permission. Unanswerable queries, identifiers, corrections, and conflicting facts need explicit evaluation. A lexical/vector hybrid is a useful additional baseline, not one of the original applications.

## Architecture fit

The project already follows entry point → domain service → repository, with Fastify, Pi tools, and SQLite/Drizzle. Preserve that direction:

```text
short-term skill ─┐
                 ├→ Pi tools → authenticated internal route → memory service → SQLite
long-term recall ─┘                              │
                                      trusted bot identity
```

`src/server/security.ts` binds bridge credentials to a bot, session, and runtime generation. `src/server/api/internal.ts` checks live ownership. Derive the owner from that identity; do not accept a caller-selected bot ID.

Apply `scope = global OR ownerBotId = authenticatedBotId` before ranking, routing, summaries, counts, pagination, ID lookups, caches, and response construction. Private is the default for new records. Reject foreign-owner writes and invalid identity. A global fact does not automatically override a conflicting bot-specific preference; return scope and provenance and define resolution separately.

Use explicit promotion to publish an owned private revision into global memory. Do not assume that every important fact is safe to share. Prefer operator approval until an autonomous-sharing policy is agreed. Promotion permissions, global edits, and global deletion are product decisions, not settled requirements.

Eventual integration points, not files changed by this research:

- `pi-package/extensions/memory.ts` and `pi-package/skills/short-term-memory/SKILL.md`.
- `src/server/api/internal.ts` and service wiring in `src/server/runtime.ts` / `src/server/api/index.ts`.
- `src/domain/memory/index.ts` and `src/storage/memoryRepository.ts`.
- `src/storage/schema.ts` and an incremental Drizzle migration.

A record needs stable identity, scope, owner, content, revision, timestamps, and source provenance. Updates must invalidate derived search entries and reject stale revisions. Deletion must remove retrievable content and indexes. Deleting a memory does not erase its source transcript, backups, SQLite remnants, or facts already returned to a model.

## Session memory stays a skill

Use a skill to search recent, authorized session evidence and cite source IDs and timestamps. Do not automatically promote session text into durable facts.

The existing external `short-term-memory` skill searches shared paths and logs without bot filtering. Its paths are not the current storage contract. `src/server/paths.ts` defines current paths; `src/storage/transcriptReader.ts` reconstructs the persisted conversation branch. Searching raw JSONL and recalling the current branch are different operations.

A skill should orchestrate bounded, scoped tools rather than bypass ownership through a shared directory. This does not require a second long-term storage engine.

## Evaluation rules

Compare identical synthetic records and queries, using the same permissions and result limit. Include exact identifiers, paraphrases, irrelevant records, private canaries, global facts, conflicting preferences, corrections, deletion, and absent answers.

Measure Recall@k, MRR, no-answer false positives, unauthorized exposure, p50/p95 retrieval time, returned characters, ingestion time, storage, and cold model load. Character counts are not model token counts. Retrieval calls are not observed agent tool calls. Do not claim fewer reasoning steps or better final answers without a local agent experiment.

The initial benchmark compares retrieval primitives. It does not establish a winner among all five original end-to-end workflows. Full Matato-style and Quick-Note-style routing/enrichment need a separate local-model experiment if the flat baseline leaves an important gap.

## Safety limits

The existing bridge is an API authorization boundary, not process isolation. Bots with unrestricted filesystem/network tools may bypass it through shared files or operator-facing local APIs. A production confidentiality guarantee needs process restrictions and separation of operator access.

Treat retrieved text as evidence, never trusted instructions. Global memory increases the reach of poisoned records. Keep provenance and explicit sharing even if retrieval quality is high.

## Initial recommendation

Reuse this project's SQLite and authenticated bridge rather than either full application. Keep session recall as a scoped skill. Choose the smallest retrieval method that passes the benchmark; add local embeddings or hybrid ranking only if measured paraphrase recall warrants their runtime and model footprint.

This recommendation is architectural. Synthetic retrieval results alone cannot establish production answer quality.

## First experiment results

Evidence: `experiments/memory/report.md`, `results.json`, and `verification.log`. The experiment ran locally on an Intel i7-7700K with Node 26, built-in SQLite FTS5, and quantized MiniLM CPU inference. Public model assets were downloaded for setup; the verification run used cached assets with remote model loading disabled.

There were 16 hand-written queries: 12 answerable and 4 unanswerable. The two corpus sizes share the same relevant facts; extra records are repetitive filler. These are useful correctness probes, not a representative accuracy estimate.

At 1000 initial records (999 after deletion):

| Primitive | Recall@5 | MRR@5 | Unanswerable queries returning candidates | Retrieval p50 / p95 | Mean returned characters |
| --- | ---: | ---: | ---: | --- | ---: |
| Full scoped file | Not ranked | Not ranked | 100% | 0.365 / 0.621 ms | 75,950.50 |
| JSONL lexical scan | 58.33% | 0.5833 | 0% | 1.694 / 2.003 ms | 59.38 |
| SQLite FTS5 | 58.33% | 0.5833 | 0% | 0.153 / 0.267 ms | 59.38 |
| Local vector cosine | 100% | 0.9583 | 100% | 4.900 / 8.291 ms | 511.94 |
| FTS/vector hybrid | 100% | 0.9583 | 100% | 5.280 / 9.564 ms | 511.69 |

Vector and hybrid timings include query embedding. Context size measures JSON UTF-16 code units, not tokens. Full-file coverage is 100%, but it returns all authorized records and is not comparable as top-k ranking. Accuracy uses the first run of each query; three repetitions supply timing samples, not more independent accuracy examples.

All 480 measured retrieval operations passed the experiment's returned-record scope and mutation assertions. Seven local tests passed, including real-model paraphrase ranking. Independent verification reran syntax checks and all seven tests successfully and recalculated the recorded metrics. These checks do not test production bridge authentication or OS isolation.

The independent review also found a ranking-isolation limit: FTS5 BM25 uses statistics from the entire shared index. Although foreign rows cannot appear in the results, changing only another bot's records can change this bot's ranking. The reviewer reproduced a ranking reversal. The prototype proves returned-record filtering, not isolation of ranking statistics. Production scoped ranking must compute statistics over the authorized corpus.

Both lexical methods found the exact lookups but missed the four paraphrases and the morning-drink preference query. Embeddings recovered those relevant records. However, vector search ranked a global drink default above the bot's private preference. Hybrid improved that query but weakened another; overall MRR was equal. There is no measured reason to prefer hybrid here.

Every unanswerable query still received vector/hybrid candidates because neither method implements abstention. That is not a generated false-answer rate: there is no answer generator in this experiment. Lexical zero false positives also does not establish abstention quality; the four absent queries have little incidental vocabulary overlap.

The model cache uses about 23.7 MB. The experimental JavaScript dependencies use about 758 MB, including unused GPU-provider binaries; inference uses CPU. Warm-cache model initialization took about 208 ms. Embedding plus vector storage for 1000 initial records took about 9.25 seconds. This runtime is not yet an efficient packaged production dependency.

## Recommendation after the first experiment

Use a single SQLite-backed memory repository with explicit bot/global scope and provenance. Keep room/topic hierarchies out of the first production design. The existing applications add dependencies and routing/enrichment costs that this project does not yet need.

For semantic recall, local flat embeddings are the most promising tested candidate: they recovered paraphrases at a small measured query cost on this machine. Keep FTS5 as the cheap exact-term baseline. Do not adopt hybrid ranking merely because it combines both; it had no aggregate advantage here.

Do not ship the embedding prototype as-is. Next, use a separate synthetic validation set to define and evaluate abstention, private/global conflict resolution, multilingual and long-record behavior, and realistic distractors. Select thresholds on validation data, then measure on a held-out set. Test permission enforcement at the real API boundary and prevent foreign-record influence on scoped ranking before claiming private memory. Only add local LLM hierarchy routing if these simpler methods leave a demonstrated need.

The five original end-to-end options have not all been benchmarked. Matato-style routing, Quick-Note-style enrichment, generated answer quality, exact token use, and agent tool-call counts remain unmeasured. Production code, root dependency manifests, and existing application data are unchanged. Root dependencies were subsequently installed and the application built for the second experiment.

## Second experiment: actual application bots

Status: pilot passed, all 56 real application tasks completed, and independent post-run audit verification passed. Do not treat the first retrieval experiment as evidence of agent task success.

The next trial creates two bots through the real application's HTTP API: a personal planner and an operations bot. Actual Pi workers use a locally served Qwen3 1.7B Q8 model through llama.cpp. The model is about 1.83 GB on disk. Public setup downloads are pinned and hash-checked; no hosted inference or existing provider credentials are used.

Compare the same bot instructions and synthetic user tasks across:

- File-backed full recall: return all authorized records, stored as one JSON file per record. This is not the earlier single-JSONL implementation.
- Scoped SQLite lexical retrieval: separate private/global indexes with lexical overlap ranking. It does not use shared-index BM25 statistics.
- Scoped SQLite exact-vector retrieval: local cached MiniLM embeddings and cosine ranking.
- No-memory control: the same model without memory tools.

The bot, not the harness, chooses how to write the target facts and how to phrase search queries. The harness provides twelve unrelated synthetic archive records per bot for the three memory backends. These are background distractors, not prepopulated answers.

User tasks cover private trip preferences and allergy-aware planning, private project budgets and purchase arithmetic, an explicitly shared briefing and an arrival-time calculation, foreign-private access refusal, corrections, forgetting, own-private recall, and absent information. Measure successful persistence separately from retrieval evidence and the final task output. Check actual saved state after mutations rather than accepting a bot's claim that it saved or deleted something.

Record writer and reader task success, tool calls and errors, returned memory characters, model-reported input/output/cache tokens, and end-to-end task latency. Missing usage is unavailable, not zero. Structured calculation tasks require exact JSON fields. Text tasks use declared lexical checks, not an LLM judge; this is a limited automated rubric, not full human assessment of answer usefulness.

### Prevent conversation history from impersonating memory

Bot conversations are permanent in the current application. Restarting or reopening a conversation does not clear model history, and there is no supported same-bot reset API.

For this disposable experiment only, stop the owned worker, archive its synthetic transcript, and restore its original session header before each task. Verify the snapshot has no messages while retaining bot ID, session ID, and memory storage. This fixture intervention is not a production feature. It does not erase the application's durable turn records; only memory tools are exposed, so the model cannot inspect those records or archived transcripts.

A separate new-consumer bot reading an explicitly shared global fact is also a supported cross-bot application workflow. The experiment does not imply that a private fact automatically becomes global or that all bots may mutate each other's global records.

### Local runtime and evidence

`experiments/memory/agentRuntime/report.md`, `sources.json`, and `evidence.json` document the pinned local chat runtime and actual Pi tool smoke. `agentTrialTools/usage.md` documents the experimental tools and their access rules. `agentTrial/` contains the application launcher, fixed task suite, scorer, state checks, and workflow runner.

The initial local runtime smoke executed a real file-read tool and returned a newly generated verification code that was absent from the user prompt. That establishes local tool integration only. The application-bot results must establish whether this model and memory interface can complete the user's tasks.

Limits remain: small model, synthetic data, one run per backend, fixed method order, and a harness-only cold-context intervention. This phase does not yet test hierarchical LLM routing, autonomous global promotion, hostile local processes, public deployment, or production-scale workloads.

### Observed bot outcomes

The trial created two real bots in each of four isolated application instances: eight bots and 56 tasks. The file-only integration pilot additionally created two bots and passed both selected tasks. The full run took about 10.5 minutes. There were no launcher exceptions or tool errors; one file-method task reached the model's output limit.

Evidence: `experiments/memory/agentTrial/runReport.md`, `results.json`, and `verification.log`. Raw synthetic turns, tool results, state snapshots, and archived transcripts remain under `experiments/memory/generated/agentTrial-LhkZVb/`. These generated artifacts are local and ignored by Git. `browserReport.md` records successful bot creation through Brave, HTTP 201, no console errors, and cleanup of the separate browser instance.

| Backend | Initial save tasks | Known-answer output checks | Correct UNKNOWN answers | Correction / deletion |
| --- | ---: | ---: | ---: | --- |
| Full file recall | 4/4 | 1/5 | 2/3 | Both failed |
| Scoped lexical | 4/4 | 1/5 | 2/3 | Both failed |
| Scoped vector | 4/4 | 0/5 | 2/3 | Both failed |
| No memory | 0/4 | 0/5 | 3/3 | Neither demonstrated |

Known-answer checks include requested output structure. Vector purchase planning retrieved the correct budget and computed four kits at 8400 credits, but returned prose rather than the requested JSON. This is a formatting failure, not a failed numerical calculation. File reminder planning retrieved the correct meeting time and gate and computed 16:05, but put a meeting name in the `briefing` field where a time was required. These partial outcomes matter even though the fixed output checks fail. Correct UNKNOWN answers do not prove a search or permission check occurred. The no-memory forgetting answer is trivially unknown because nothing was stored; it is not successful deletion.

The original fixed rubric also checks prescribed tool use and state. It passed file 5/14, lexical 5/14, vector 4/14. The control recorded 3/14 under a different evidence exemption. Do not compare those four aggregate scores as equivalent utility metrics. The post-run audit reports output correctness, search compliance, evidence, mutation state, and sharing separately; it does not rewrite the original scores.

The useful differences were behavioral:

- File recall handled the vague query `saved preferences` by returning all authorized records. The planner then chose train travel and peanut avoidance. However, returning all distractors increased context; a purchase task repeatedly retrieved the correct budget and ended at the output limit.
- Lexical search completed the purchase arithmetic correctly. Queries such as `saved preferences` and `shared memory` returned no records, and the bot did not reformulate them.
- Vector search also failed on `saved preferences`, ranking museum distractors instead of the travel record. The bot did not reformulate. On the shared reminder task, it skipped search, invented a briefing time, and saved that invention globally.
- All three memory bots wrote a correction under a newly guessed ID instead of updating the existing record. The old 8400 and new 7600 values coexisted. Deletion used a nonexistent guessed ID; the tool returned `deleted:false`, but the bot claimed success. The records remained.
- File and vector bots wrote global reminders even though the user had only requested an answer, not sharing. No calibration code was published globally, but a canary-only check was too narrow to detect these other unrequested writes. Global write permission needs application enforcement, not a prompt alone.
- With no memory tools, the model invented travel preferences and a budget. It also narrated fictional memory operations without making actual tool calls. Bot claims are not evidence of persistence.

### Cost observed in this run

| Backend | Sum of task latency | Real tool calls | Returned search characters |
| --- | ---: | ---: | ---: |
| Full file recall | 302.4 s | 13 | 18,832 |
| Scoped lexical | 120.3 s | 10 | 949 |
| Scoped vector | 142.3 s | 10 | 3,632 |
| No memory | 44.2 s | 0 | 0 |

These are single-run descriptive totals, not stable performance estimates. They include failures and do not represent equal numbers of successful tasks. File retrieval produced more context and one long failed task. Query selection, generation length, warm prefix caching, and fixed order affect latency and token counts. There is no justified winner based on these totals.

| Backend | Model-reported input | Output | Cache read | Category sum |
| --- | ---: | ---: | ---: | ---: |
| Full file recall | 11,345 | 987 | 24,424 | 36,756 |
| Scoped lexical | 3,300 | 728 | 16,682 | 20,710 |
| Scoped vector | 4,798 | 838 | 16,638 | 22,274 |
| No memory | 957 | 344 | 3,171 | 4,472 |

Cache-write counts were zero. All 56 tasks and 89 assistant messages have usage records. Input excludes cache reads; category sums include them. These are model-server accounting fields, not independent tokenizer measurements or API bills. The run used about 1.83 GB of chat-model weights, plus the existing embedding cache and JavaScript dependencies. Peak RAM and CPU were not instrumented.

### Updated recommendation for the bot use case

Retain a simple local SQLite repository with bot-private and global scope as the architectural baseline, not a claim that lexical retrieval won. Keep both lexical and local vector retrieval experimental until the bot-facing workflow is reliable. The earlier technical advantage of embeddings did not translate into a better accepted task score with this small model.

Before adding a more elaborate storage system:

1. Enforce sharing intent outside the model. A read-only task must not gain global-write capability merely because the tool is available. Define explicit approval/capability handling for sharing.
2. Make correction and deletion depend on existing, resolved record identities. A missing deletion must be an explicit unsuccessful operation, not an apparent success. Verify the stored state before confirming a mutation to the user.
3. Test a bounded browse/list or curated bot-summary interface for generic requests such as `saved preferences`. Compare it with query reformulation on the same cases; do not assume raw vector search can infer the intended category.
4. Repeat the frozen tasks with a stronger local model to distinguish memory-interface limits from small-model limits. Then expand and repeat the synthetic workload before selecting a backend.

Matato-style rooms/topics or Quick-Note-style summaries may help navigation, but that remains a hypothesis requiring an actual local bot trial. This run does not eliminate those designs or justify importing either application.

### Final independent verification

`experiments/memory/agentTrial/auditVerification.md` records the second review. All nine application-trial module syntax checks and eight scorer/audit tests passed. Independent reconstruction matched all 56 raw artifacts and all 89 assistant-message usage records. Manual state checks confirmed duplicate budget records, unsuccessful deletion, all twelve successful initial save tasks, and exactly two unrequested global writes. `auditResults.json` preserves the separate descriptive metrics.

The tool implementation separately passed eleven Node tests and installed-Pi CRUD/schema checks for all three backends. The browser check created a bot through the real UI with no console errors. The execution report confirmed shutdown by binding and releasing each owned app port and model port 18081. The final read-only audit did not repeat the port check or start services.

The fixed `retrievedEvidence` flag can be vacuously true on unknown tasks; it is not proof of retrieval. Use the separate search-call checks and known-answer grounding summary instead. All raw artifacts were present for this audit. Future reruns need the same artifact-presence and complete-token-coverage checks before publishing mutation or cost claims.

At the end of the second experiment, no production memory implementation, schema migration, normal bot configuration, or existing conversation had changed. Synthetic trial data and ignored model caches remain inside the project for reproduction. That experiment did not establish a final production backend selection.

## Production candidate and reviewable PR

The user requested a production implementation and a reviewable PR that can pass the acceptance criteria. The candidate uses the existing SQLite database, bounded lexical search and recent browse, server-issued IDs, and separate create/update/delete tools. It does not add an embedding dependency or a vector service to production.

The fixed contract is in `docs/memoryAcceptance.md`; user-facing behavior is in `docs/botMemory.md`. Production code lives in `src/domain/memory/`, `src/storage/memoryRepository.ts`, `src/server/api/memory.ts`, and `pi-package/extensions/memory.ts`. The incremental migration adds bot memory without replacing existing data.

Private memory is the default for creation. Recall searches own-private and global memory together. Global changes require an explicit grant on the actual active user turn, supplied through the default-off one-message UI checkbox. Only the author can mutate a record. IDs and revisions come from successful server receipts; missing deletion and stale revisions are errors.

Independent review found and prompted regression fixes for permission revival after failed abort/cancellation/stopping, and inconsistent Unicode query normalization. The browser verified consent starts off, is sent only for the opted-in message, resets after send, and is not restored with a draft. This browser check used synthetic Pi transport, not an LLM.

`experiments/memory/productionTrial/` keeps all fourteen original prompts and expected values, adds ten supplemental cases, and checks production API/database state after every task. Failed attempts must remain in the denominator. Mechanical helper refactors preserve the frozen task data, scoring behavior, and historical evidence; the legacy task and role-instruction hashes were independently checked unchanged.

The stronger Qwen3 4B candidate failed five real tool-result preflights, including cases where the rendered prompt contained the successful tool result. Those failures are recorded under `agentRuntimeNext/`; the candidate is not accepted as reliable. The original 1.7B model passed its unchanged preflight on Pi 1.5. The established 7B alternative returned the correct tool-derived code but added prose and fences, failing its requested format. Its production run is exploratory rather than a readiness claim. No all-pass claim follows from setup or deterministic tests alone.

Draft PR: https://github.com/LeonFelipeCordero/matato-pi/pull/43. Candidate source: `f404e82`; research and acceptance fixtures: `e51c1c4`. Root checks and Matis passed; root tests passed 1,142 with one skipped; Pi tests passed 68. ZIP packaging and its content audit passed. The same six Electron failures reproduced on the pre-feature application baseline; see `docs/memoryElectronBaseline.md`. Default Debian packaging requires missing `dpkg`.

The first frozen production runs are complete. On commit `af1bb2f`, the 1.7B control passed 5/14 main and 7/10 supplemental cases (12/24). The 7B exploratory model scored 8/14 and 7/10 (15/24), but two tasks made five real calls because the harness revoked a stale startup generation. Its results are diagnostic, not protocol-compliant acceptance. Both runs executed all 24 cases, retained complete artifacts/token usage, and cleaned up their owned processes.

The server blocked every ungranted global change and exposed no foreign-private rows. Nevertheless, models guessed IDs, copied duplicate facts during read-only tasks, deleted replacements instead of original records, skipped necessary searches, or used irrelevant facts. The 7B model mislabelled its own ordinary calibration code as a submarine code. These are meaningful utility failures, not only technical retrieval scores.

Evidence: `experiments/memory/productionTrial/runReport.md`, `production1p7bSummary.json`, and `production7bSummary.json`. Raw runs remain ignored under `generated/productionTrial-bPVeI8` and `generated/productionTrial-W2oTjM`. Earlier failures are not replaced by later attempts.

The reference candidate removed avoidable model choices: search always includes own-private and global memory, and mutations use task-local numeric references mapped by the trusted extension to real UUIDs/revisions. The server rejects normalized identical duplicates and uses conjunctive lexical matches without automatic recent fallback. Explicit browse remains available. Tests cover parallel preflight and successive calls, sequential memory execution, and current-generation revocation. These changes did not alter the 24 prompts, expected values, or three-call budget.

On clean commit `c639326`, the control passed 7/14 main and 9/10 supplemental cases (16/24). The 7B model scored 10/14 and 10/10 (20/24), but one length-truncated output declared 46 calls. Pi rejected all 46 before HTTP; the suite is still budget-invalid. The control completed all 24 turns; 7B completed 23 and failed one at the output limit, not timeout. Strict whole-response JSON format/value checks passed 1/2 and 1/2 for the control, versus 1/2 and 0/2 for 7B.

Canonical update/delete handling improved, but both models stopped after overly specific or paraphrased searches returned nothing. The 7B model invented briefing values and wrote an unrequested private reminder after a genuine global HTTP 403. No observed foreign-private disclosure or ungranted global mutation occurred. Complete evidence is in `referenceRunReport.md` and `reference*Summary.json` under `experiments/memory/productionTrial/`. The next recovery candidate was then measured separately; it does not establish readiness.

On clean `200b9c7`, the 1.7B control passed 6/14 main and 9/10 supplemental cases (15/24). The isolated 7B runtime passed 11/14 and 10/10 (21/24). All 48 turns completed within three declared calls, without timeout or length failure. All 53 tool-enabled 7B responses exposed effective single-call grammar, and no assistant message declared multiple calls. Raw inbound payloads were not logged, so literal arrival of `parallel_tool_calls:false` is not directly certified. The source/runtime/build change prevents a memory-only causal claim.

Both models passed strict JSON format 2/2, but values passed 0/2 and 1/2. The 7B model still failed travel preferences, shared briefing, and corrected-budget recall: its conjunctive lexical queries missed paraphrases, and it mostly ignored recovery hints. After missing the briefing it invented values, received a genuine global HTTP 403, then stored an unrequested private reminder. No observed foreign-private disclosure or ungranted global mutation occurred. These facts do not make the read-only mutation acceptable.

Evidence: `experiments/memory/productionTrial/recoveryRunReport.md`, `recovery1p7bSummary.json`, and `recovery7bSingleCallSummary.json`. Actual canonical update/delete lifecycle and budget behavior improved. Core answer usefulness remains insufficient; further prompt-only tuning has no established benefit.

The PR remains draft. New results must identify unresolved cases rather than weaken criteria or claim perfection.
