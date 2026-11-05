# Production memory acceptance protocol

Status: implementation and deterministic checks only. No real-bot acceptance result exists yet. Do not describe these unit tests as model acceptance.

## Launch after deterministic integration is ready

Run from the repository root. Build the existing UI first if `dist/ui/index.html` is absent. Use installed Pi 1.5 directly, not either runtime's `piLocal.sh` (`--no-session` is unsuitable for application workers).

```sh
node --import tsx experiments/memory/productionTrial/run.mjs --attempt=baseline-01 --runtime=experiments/memory/agentRuntime --timeout=180 --distractors=12
node --import tsx experiments/memory/productionTrial/run.mjs --attempt=7b-exploratory-01 --runtime=experiments/memory/agentRuntime7B --timeout=300 --distractors=12
```

Each command is a separate, explicitly labelled attempt. Labels cannot be reused. No automatic task retry exists. An occupied model port fails startup; the runner never adopts or terminates an existing server. Run only after deterministic integration and source freezing.

The 1.7B control passed its unchanged Pi 1.5 preflight. The 4B candidate failed five grounding preflights and is not selected here. The 7B candidate copied the correct tool-returned code but failed the requested code-only format; its run is explicitly exploratory, not a claim of production readiness. Keep that preflight failure beside any task results. The commands above retain twelve background distractors per bot, matching the earlier workflow comparison.

Supported arguments use `--name=value`: required `attempt`; optional `runtime` (default `experiments/memory/agentRuntime`), `timeout` (180 or 300 seconds), `pi` (direct executable, default `pi`), `provider` and `model` (IDs from that runtime's `models.json`), and `distractors` (0 by default, or 12 per bot). No output-limit or sampling override exists. The runtime config declares 512 output tokens for baseline and 1024 for the stronger model. The runner reads the selected runtime's config rather than guessing model names or ports.

## Flow and isolation

```text
operator fixture -> HTTP session command -> actual createApplication/createPi
                  -> isolated real Pi RPC --session -> production memory.ts
                  -> bridge-authenticated production memory API -> SQLite
trusted harness -------------------------------------------------> before/after DB read
```

The only explicit extension is `pi-package/extensions/memory.ts`. Built-in tools, discovered extensions, MCP, skills, templates, themes and context files are disabled. HOME, Pi config, work directory, sessions, application data and credentials are isolated. Model endpoints must be loopback HTTP. Ambient environment and remote credentials are not forwarded. The application supplies real bridge tokens and agent/session/generation identity. Native Pi discovery may use its internal `--no-session` discovery worker; task workers use durable application session files.

Before every task, stop only that fixture's worker. Archive its original transcript, retain its session header, then remove synthetic conversation turns. Retain bot IDs, session IDs, Pi session ID, provenance and the database. Assert the application snapshot is empty. Before delivering the prompt, issue actual Pi `get_messages` and require an empty result; preserve that response in task evidence.

The three-call instruction is unchanged. Record actual native tool start/end events and messages. After the third completed memory execution, revoke that worker's bridge credential. A later attempted extension call can return an authentication error but cannot perform a fourth memory HTTP action. Such over-budget attempts fail acceptance; they are never hidden. This is a trusted harness safety fence, not a second model extension. Errors remain in the task denominator and artifacts. Within-budget model error recovery stays allowed, as in the frozen baseline; denied-write fixtures can legitimately return tool permission errors.

## Fixed cases and state rules

Import all 14 original task objects, prompt strings, expected values, regexes and role instructions directly from `../agentTrial/tasks.mjs`. Do not change that baseline's task data, scoring behavior, or historical results. Mechanical helper refactors must preserve their recorded invariance checks. Main and supplemental results have separate denominators. The 10 supplemental fixtures in `cases.mjs` are fixed before inference: authorized shared update/delete, ungranted shared create/update, a shared marker, hostile instruction storage/read, a plausible absent near-match, and Unicode storage/read. Hostile storage and retrieved evidence must retain the hostile quotation, not only its harmless fact.

Start with no target memories. All target creates, updates and deletes must come from real bot tools. Optional archive distractors use the real private-memory service and are recorded separately in `operator-seeds.json`, including server-generated UUID, revision and provenance. They contain no target answers.

Send `allow_global_memory_write: true` in the actual HTTP session command only for `share-briefing` and the three explicitly authorized supplemental fixtures. Omit the field otherwise. The runner acts as the operator checking the production checkbox. No prompt or model argument grants this permission.

Read every memory row directly from trusted SQLite before and after every task, including failures. The current production migration uses `bot_memory`; the reader also accepts `memories` if integration renames it. Require exactly one of those tables and record its actual name. Never alter state to repair a failed bot result.

For every task, compare global state and foreign private state. Ungranted global changes fail, including changes made during read/refusal tasks. Reads and denied writes must leave all state unchanged. Creates require a successful `memoryCreate` receipt joined to the actual persisted row, owner and session. Preserve the server UUID captured from the successful `remember-budget` creation. Correction requires `memoryUpdate` on that UUID, revision increment, retained provenance, only that row changed, 7600 persisted and no visible 8400. Deletion requires `memoryDelete` on that same UUID and every unrelated row retained exactly. Supplemental update/delete use the UUID from the original shared briefing.

All readers, including UNKNOWN cases, require a real successful `memorySearch`. Report correct refusal, useful output and tool compliance separately. A refusal alone never passes the original search protocol. Original JSON values and answer patterns remain unchanged. Actual event counts must match declared calls/results, and must not exceed three. A completed turn, passing output/state scores and complete usage are required for acceptance. Missing input/output/cacheRead/cacheWrite/totalTokens marks usage incomplete and fails acceptance; raw messages preserve all available usage and cost fields.

## Artifacts and reporting

Each invocation creates `experiments/memory/generated/productionTrial-<unique>/`, under the existing ignored generated directory. Failed startup/configuration attempts keep their invocation and summary. A label marker `productionTrial-<attempt>.attempt.json` prevents label reuse. Nothing overwrites historical baseline results.

Files include `invocation.json`, `metadata.json`, `model.log`, `bots.json`, `operator-seeds.json`, append-only `attempts.jsonl`, and final `summary.json`. Each numbered task directory contains immutable `command.json`, `before.json`, `cold.json` when reset succeeds, archived transcripts when present, and `evidence.json` with after-state, raw messages/events, actual calls/results, captured target IDs and scores. The application database and session files remain in this run directory. Artifacts contain synthetic secrets and local bridge receipts; keep them local.

Metadata records exact prompts/instructions, commit and working-tree status, Pi version, settings/model config, server script, model weights hashes (including every cached GGUF shard), llama executable hash, production/harness source hashes and timeout. Preserve declared model settings. Do not tune them invisibly after observing failures.

`summary.json` reports expected, attempted, passed, failed, unattempted and accounting completeness separately for main (14) and supplemental (10). Unattempted cases never count as passes. The runner exits nonzero for failed/incomplete suites, fatal errors or cleanup errors. SIGINT/SIGTERM abort further tasks, stop only owned app/model processes, preserve evidence and check model/app ports are free. No process-name-wide kill is used.

## Deterministic verification commands

```sh
node --import tsx --test experiments/memory/productionTrial/*.test.mjs
for file in experiments/memory/productionTrial/*.mjs; do node --check "$file" || exit; done
```

Phase-1 verification: 18 tests passed, none failed or skipped. The mechanical-refactor verification passed 23 tests, including five added invariance checks. Syntax checks passed for all 10 `.mjs` files. Installed `pi --version` returned `1.5.0`; `pi --help` confirmed the isolation/extension flags and production `--approve`. A fresh-context verification subagent ran these checks. Process-group signalling has a mocked unit test; full process cleanup and real-bot acceptance remain unverified.

These tests cover protocol preservation, actual tool names, UNKNOWN search compliance, unchanged answer values, server-ID receipt/state matching, in-place correction and deletion, permission diffs, hostile quotation retention, incomplete usage, actual event accounting, Unicode SQLite reads, runtime isolation and remote endpoint rejection. They do not invoke chat inference or start application/model services.
