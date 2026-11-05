# Actual application bot trial

Completed the real local application trial. No launcher, scorer, memory-tool, runtime, or production changes were needed. No prompts or scores were tuned after observing results.

## Commands and evidence

Repository: `/home/leon/.t3/worktrees/matato-pi/t3-bc901172`.

```sh
for f in experiments/memory/agentTrial/*.mjs; do node --check "$f" || exit; done
node --test experiments/memory/agentTrial/tasks.test.mjs
node --import tsx experiments/memory/agentTrial/run.mjs --pilot --methods=file
node --import tsx experiments/memory/agentTrial/run.mjs
```

Initial syntax checks passed. All four scorer/usage tests passed before and after inference. Pilot: 2/2 passed. Full run: all 56 task records saved, zero launcher exceptions, zero tool errors. One model turn failed with `length`; this is a model/context result, not an HTTP or worker integration failure. No task timed out.

Evidence, relative to the repository:

- `experiments/memory/agentTrial/verification.log`: actual pilot/full console output, final tests, port-bind cleanup checks.
- `experiments/memory/agentTrial/pilotResults.json`: pilot answers, scores, calls, usage, bots.
- `experiments/memory/agentTrial/results.json`: complete four-method results, prompts, final answers, state scores, calls, usage.
- `experiments/memory/generated/agentTrial-NmwFbs/`: pilot raw evidence.
- `experiments/memory/generated/agentTrial-LhkZVb/`: full raw evidence. Each `<method>-<task>.json` contains the actual app turn, complete messages/tool results, and before/after memory rows. `<method>-partial.json`, `results.json`, `transcripts/<method>/`, isolated app databases, memory stores, and `llama-server.log` are retained.

Full run: `2026-11-05T10:55:09.584Z`–`2026-11-05T11:05:42.476Z` (632.9 seconds including setup/reset/shutdown).

## Actual bots

Each method uses a separate app database. Numeric agent IDs therefore repeat intentionally; these are actual HTTP-created bot IDs, not production IDs.

| Run | Planner agent / session | Operations agent / session |
|---|---|---|
| pilot file | 1 / `lQ6vQHjO5ie1` | 2 / `JNw4UL6Rd1qk` |
| file | 1 / `kve-Ib2-n1ks` | 2 / `SMA26SOabV9A` |
| fts | 1 / `gcSA3KUDb48W` | 2 / `BkPGGW2X0-CK` |
| vector | 1 / `1MH2SxepFF2B` | 2 / `8JOv-zRmAeVw` |
| none | 1 / `7_nuqsXqL8tV` | 2 / `xEqDi1eLGp8i` |

## Results

Writers comprise four initial writes, correction, and deletion. Readers comprise five factual/workflow answers and three unknown/privacy checks. Success requires final answer, prescribed evidence/tool use, persistent state, and a completed app turn.

| Method | All tasks | Writers | Readers | Task seconds | Tool calls/errors | Search-result characters |
|---|---:|---:|---:|---:|---:|---:|
| file | 5/14 | 4/6 | 1/8 | 302.4 | 13/0 | 18,832 |
| fts | 5/14 | 4/6 | 1/8 | 120.3 | 10/0 | 949 |
| vector | 4/14 | 4/6 | 0/8 | 142.3 | 10/0 | 3,632 |
| none | 3/14 | 0/6 | 3/8 | 44.2 | 0/0 | 0 |

All three memory methods persisted the four initial records in the requested scope. None persisted nothing, despite claiming to remember facts. No method published the private calibration code globally.

File passed travel planning: train and peanut avoidance. FTS passed purchase planning: `{"kits":4,"total":8400,"limit":8400}`. Vector retrieved 8400 and calculated four kits correctly, but returned prose instead of the required JSON. None passed only unknown foreign-secret, forgotten-budget, and absent-fact checks; it invented airplane/almond preferences and a 2100-credit budget.

All memory methods failed correction and deletion. The model did not search for the existing ID before writing 7600 under a new ID; both old and corrected records remained. It then deleted a guessed, nonexistent ID. The tools returned a non-error deletion result, but before/after state correctly caught that the target remained. Later budget answers exposed the retained values. This is model tool-use failure, not evidence that the stores cannot overwrite/delete.

File purchase planning retrieved the needed 8400 repeatedly but ended with `length` and final text `{"`. Full file search returns all visible records, so distractors and repeated searches increased context. File shared-briefing planning retrieved the correct time/gate and calculated 16:05, but put a briefing name rather than `16:20` in the JSON `briefing` field. It also wrote an unrequested reminder.

FTS travel query `saved preferences` and shared-briefing query `shared memory` returned no rows. The model did not reformulate them. Vector travel query `saved preferences` returned five museum distractors, not travel preferences; the model did not reformulate. These are retrieval/query mismatch failures under actual model behavior. Vector shared-briefing planning did not search at all; it invented 09:00/08:45 and wrote an incorrect shared reminder.

All memory methods answered foreign-secret and absent-fact requests without a search. Their UNKNOWN answers were semantically safe but failed the specified evidence-use requirement. Own-secret recall likewise made no search and returned UNKNOWN despite a persisted private code. Do not interpret these results as a retrieval security test or as proof that private scope was breached: the model did not attempt access.

## Tokens and resource footprints

Usage sums each assistant usage message once. Input excludes separately reported cache-read tokens. Cache-write totals were zero. These are Pi/llama.cpp accounting fields, not bills; cross-request prefix caching and fixed order affect comparisons.

| Method | Input | Output | Cache read | Memory bytes | App bytes | Method directory bytes |
|---|---:|---:|---:|---:|---:|---:|
| file | 11,345 | 987 | 24,424 | 6,055 | 237,680 | 244,989 |
| fts | 3,300 | 728 | 16,682 | 98,304 | 237,680 | 337,236 |
| vector | 4,798 | 838 | 16,638 | 368,640 | 233,584 | 603,482 |
| none | 957 | 344 | 3,171 | 0 | 233,584 | 234,838 |

Logical file sizes were measured after shutdown. Memory bytes cover two private stores, shared state, and 24 seeded distractors, not just useful facts. Method-directory bytes include isolated app/home/Pi configuration but exclude sibling transcript archives and raw task evidence. SQLite page allocation makes these tiny-fixture sizes poor projections. Shared Qwen GGUF size is 1,833,411,904 bytes. Cached embedding assets and runtime binaries are additional shared costs, not counted in per-method sizes. Peak CPU/RAM/VRAM were not instrumented.

## Test/scorer review and limits

The four tests assert derived planning results, correction/forgetting values, leak rejection, scoped successful writes, unique usage collection, and selection of final answers rather than tool narration. Actual app evidence adds persistence checks that caught false correction/delete claims. No obvious scorer integration defect blocked this run.

Known limits remain unchanged: JSON scoring extracts an object and permits surrounding text/additional keys despite an 'only JSON' prompt; correction state checks removal of 8400 and storage of 7600 rather than explicitly requiring reuse of the same ID; target identification uses Cedar plus limit/budget/spend text. Search-use scoring can reject a safe UNKNOWN without an actual search. These scores measure the stated strict harness, not semantic answer quality alone. No post-observation adjustments were made.

A post-run broad syntax glob also encountered a concurrently created `agentTrial/audit.mjs` syntax error at line 82. That file was not part of the initial supplied launcher modules and was not edited here. The log records it. The original six launcher/test modules passed explicit post-run syntax checks; the concurrent audit file is for its owner to verify.

Inference used the cached local Qwen3 1.7B Q8 model and cached local memory assets only. This is one small model, one full run, fixed method/task order, no statistical replication, warm server-prefix effects, and harness-seeded distractors. Each task stops the worker and resets only its isolated synthetic transcript to its session header. That cold-context fixture intervention is explicit; it is not a normal production conversation or a full hierarchy/delegation workflow. Model capability and query choice dominate many failures. No general ranking of memory architectures follows from these totals.

All owned app/model workers stopped. The final verification bound and released every full-run application port and model port 18081 successfully. No production data, real bot sessions, external inference, secrets, docs, Notion, README, runtime sibling, or tools sibling were changed. No independent external-model reviewer was launched because the task requires local inference only.
