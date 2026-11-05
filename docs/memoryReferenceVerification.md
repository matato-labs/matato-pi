# Reference-contract verification

## Status

The reference-based candidate passed independent code review and deterministic verification before another model run. This does not establish model usefulness or readiness. PR #43 stays draft. The first failed production attempts remain in `experiments/memory/productionTrial/runReport.md` and its two summary JSON files.

## Changes

The model searches own-private plus global records, at most five, and uses current-prompt numeric references for mutations. The trusted extension resolves those references to canonical UUID/revision pairs. References do not grant permission or silently rebind. Sequential execution, preflight checks, prompt/session expiry, and mutation invalidation prevent stale or guessed reference use.

Creation rejects NFC-plus-outer-trim identical duplicates inside an immediate transaction after validation and authorization. Case and internal whitespace stay significant. Existing duplicates are not rewritten. Direct trusted repository inserts remain outside this service guarantee.

Search requires every meaningful query term. Nonblank no-match and stopword-only queries return no records. Blank query explicitly browses recent records. This reduces partial matches but can reduce recall; it is not semantic retrieval.

The test-only budget extension reserves three valid-schema memory attempts before execution and removes exhausted tools. Schema-invalid calls send no HTTP and skip the SDK preflight hook. Native errors/events remain visible; more than three declared calls still fails acceptance. The worker fence follows the current runtime generation rather than the startup generation.

Mutation scoring verifies original UUID, revision, affirmative deletion, and persisted state. Source provenance permits only canonical data or the exact known current-session presentation redaction. Historical answer scoring stays unchanged. Separate `jsonResponseScore` fields measure whole-response JSON format and expected values; suite `jsonResponse` counts distinguish attempted and unattempted cases. Historical-rule success does not imply strict JSON compliance.

## Final deterministic checks

Evidence: `/tmp/memory-final-stable-gISYEc/`; `results.tsv` records commands, time limits, exits, timestamps, and durations. No command timed out. No installation or native-module rebuild ran.

| Check | Result |
| --- | --- |
| Root `npm run check` | Passed; architecture 13/13 |
| Root `npm test` | 1,150 passed, 1 skipped, zero failures |
| Root `npm run build` | Passed; existing 529.12 kB chunk advisory |
| Post-build Node SQLite `SELECT 1` | Passed |
| Pi-package `npm run check` | Passed, including formatting |
| Pi-package `npm test` | 77 passed |
| Production-trial tests with `--import tsx` | 47 passed |
| All 18 trial `.mjs` syntax checks | Passed |
| Root Matis report/check | Passed; zero parse errors or circular groups |
| Package Matis | Two unchanged baseline parameter-count violations |
| Diff whitespace and strict size/complexity scan | Passed |

Package Matis findings are `extensions/automations.ts:50` and `extensions/bot-messages.ts:100`. Both files match the preceding commit byte-for-byte. No new package violation remains. The explicit strict scan covered 28 changed measured files and 593 callables: functions at most 100 lines, production files at most 700, tests/fixtures at most 1,000, and decision depth below four. All 480 source/config hashes stayed unchanged through verification.

## Evidence boundaries

Three integration cases execute compiled production tools through native HTTP, Fastify, and isolated real SQLite. They verify canonical identity, numeric references, revision conflicts, provenance, private visibility, global permission/author checks, duplicate rejection, and revoked authentication.

Six composed SDK cases use the production registrar and budget extension with native lifecycle/tool hooks. Their model output and HTTP receipts are scripted. They prove execution boundaries, not model acceptance. The mixed schema-error/reference-error case preserves six native attempts, performs only two HTTP actions, removes tools, and fails acceptance for exceeding the declared-call budget.

Independent review found no remaining code blockers for a new trial. The frozen case/role hash remains `ad1af2a903c9857af0af7a48454de10dbc1a46d7de3d2100d156bd05fbe5ac7a`. A test-only historical receipt projection preserves golden `860b3445961f762d8f6f8d5c474da7494dd12f10acb6acf1cf4ce93a109d70a0`; stronger current receipt checks separately pin `05c93b0646e9577dd9df64996a20450a47f3830f4532874f2c9a5a810c5461b2`. Only receipt-validity tightening is permitted over that fixture matrix. This is not a universal equivalence proof.

Historical production reports match commit `21e14fd` byte-for-byte. No actual model trial ran during this verification. Packaging and Electron were not repeated: the six demonstrated baseline Electron failures and missing Debian `dpkg` remain documented separately. Application authorization is not OS isolation.

## Recovery guidance and derivative runtime preparation

After the failed `c639326` trials, the tool adds actionable `searchHint` only for a nonblank query with zero matches and other visible records. It suggests a shorter query or explicit bounded browse; it performs no retry or automatic browse. Generic guidance prohibits treating overlapping words as subject evidence, inventing facts, storing calculations without a user request, or switching scope after denial.

The isolated `experiments/memory/agentRuntime7bSingleCall/` runtime corrects a pinned llama.cpp b12125 JSON-native grammar defect. The rejected first patch remains evidence: baseline 92/104 and first patch 100/104. V2 passes all 104 original checks and 2,240 extended native checks, including trailing whitespace, repeated wrappers, schema rejection, both templates/feed modes, and parallel-enabled compatibility. The restriction acts during generation, not by trimming declared calls. All 88 original runtime files and 16 rejected artifacts remain unchanged.

The derivative keeps the same 7B weights, context, output cap, temperature, seed and CPU thread counts. It uses port 18084 and native model `samplingParams.parallel_tool_calls:false`. Its separate server binary SHA-256 is `661f12ecfacbf267f444937ecb03dfddfd61edaba5ec59e30815d679e5156fd9`. Source, build and runtime details remain in that folder. This is a derivative-runtime experiment; future gains cannot be attributed to memory changes alone.

Independent review found no blockers. Final sequential checks passed: root check/build, 1,150 root tests with one skipped, 85 package tests, 48 harness tests, shell/module syntax, SQLite probe, and root Matis. Package Matis retains only the two unchanged baseline findings. Evidence: `/tmp/next-candidate-qa-jLJC115V/verification/` and `/tmp/next-candidate-qa-jLJC115V/actualFingerprint/`. Native grammar reruns passed both matrices. All 48 actual runtime fingerprint entries verified, including 17 top-level provenance files and both shared model shards; streaming hashing peaked at 128.44 MiB RSS. Second-shard and patch mutation tests prove those inputs affect fingerprints.

No server execution, model load or inference occurred during preparation. The optional SDK-to-mock-HTTP sampling-field check did not run. Native C++ evidence is not certified by Matis; the rejected nested fixture remains immutable evidence. Actual model acceptance and readiness remain unproven.
