# Production memory verification

This file retains the original verification rounds. See `memoryReferenceVerification.md` for the revised reference-contract checks and `memoryElectronBaseline.md` for the later Electron baseline comparison. Actual first production model failures remain in `../experiments/memory/productionTrial/runReport.md`.

## Scope and result

Verification ran on 2026-11-05, 12:23–12:27 UTC, in the shared working tree. Total elapsed time was 236 seconds. Other agents were editing API tests, browser fixtures, and experiments. These results describe the files observed during execution, not a frozen commit.

**Verification is not green.** Root typecheck, lint, architecture, production build, and Pi-package checks passed. Root tests had one stale migration-count assertion. Formatting and Matis checks failed. Packaging requires the missing `dpkg` executable; Electron tests were therefore not run.

The verification agent changed no production code, tests, formatting, dependencies, README, Notion content, or commits. This report is its only tracked change. No `npm ci`, dependency autofix, Electron rebuild, or native-module rebuild ran. No chat models or real user data were used.

## Commands and evidence

Full logs: `/tmp/memory-verification-WZsxng/`. `results.jsonl` records exact commands, UTC start times, durations, exit codes, and log paths. Commands ran under `timeout --signal=TERM --kill-after=5s <limit>s bash -c '<command>'`. Logs are local temporary artifacts, not committed files.

| Command | Timeout | Exit | Duration | Result / log |
| --- | --- | --- | --- | --- |
| `npm run check` | 60s | 1 | 7.977s | Typecheck and lint passed; format failed. `check.log` |
| `npm test` | 100s | 1 | 50.580s | 1,131 passed, 1 failed, 1 skipped. `test.log` |
| `matis report -f .` | 30s | 0 | 28.918s | Report generated. `matis-report.log` |
| `matis check -f .` | 30s | 124 | 30.030s | Timed out. `matis-check.log` |
| `npm run make` | 130s | 1 | 1.276s | Build passed; Forge requires `dpkg`. `make.log` |
| `npm run architecture` | 45s | 0 | 19.959s | 13 tests passed. `architecture.log` |
| `matis check -f .` | 75s | 1 | 28.042s | Bounded diagnostic retry completed with 48 violations. `matis-check-retry.log` |
| `npm --prefix pi-package run check` | 45s | 0 | 8.453s | Passed. `pi-check.log` |
| `npm --prefix pi-package test` | 60s | 0 | 1.000s | 67 tests passed. `pi-test.log` |

Additional bounded diagnostics finished in 0.085s with exit 0. `diagnostics.log` records the SQLite probe, `dpkg` lookup, working-tree status, migration journal, unchanged timezone test diff, and generated artifact inventory. `summary-counts.log` groups every Matis finding.

## Root failures

### Migration test assertion

Root Vitest reported 135 passing files, 1 failing file, and 1 skipped file: 1,131 passing tests, 1 failing test, and 1 skipped test.

`tests/timezone.test.ts:77`, test `incremental migration keeps existing settings and gives them the default timezone`, expected five rows in `__drizzle_migrations` and received six. The migration journal now includes `0005_bot_memory`. This is a test expectation made stale by the new migration, not evidence that memory runtime behavior failed. The assertion was not changed. No full-suite retry ran.

No compiler failure from an incomplete concurrent API test appeared. No other root test failed in this run. The test output does not establish that concurrently edited tests were complete or that later edits pass.

### Formatting

`npm run check` reached formatting after successful typecheck and lint. It reported these six paths:

- `src/domain/sessions/API.md`
- `src/server/api/internal.ts`
- `src/server/api/memory.ts`
- `src/storage/migrations/meta/0005_snapshot.json`
- `src/storage/migrations/meta/_journal.json`
- `tests/memoryBrowserFixture.ts`

No formatter write ran, including on the two permitted API paths. Other paths were outside the formatting allowance or concurrently owned. The aggregate check stopped before architecture; the separate architecture command passed all 13 tests.

### Matis

The report covered 382 files, 44 modules, 211 types, and 5,788 callables. It reported zero circular-import groups and zero parse errors.

The first check timed out at 30 seconds. One bounded retry completed and returned 48 violations: 20 weighted-complexity, 15 nested-loop, 10 parameter-count, and 3 decision-depth violations. Locations comprise 28 experiment findings, 13 test findings, 4 `src` findings, and 3 Pi extension findings. Root TypeScript excludes experiments, but `matis ... -f .` includes them.

The four `src` findings were:

- `src/domain/memory/types.ts::MemoryRepository.update`: parameter count.
- `src/storage/memoryRepository.ts::createMemoryRepository.update`: parameter count, 5 versus maximum 4.
- `src/domain/sessions/runtime.ts::SessionRuntimeController.<anonymous>`: weighted complexity.
- `src/domain/sessions/turns.ts::validateTurn`: weighted complexity.

Pi extension findings were weighted complexity in `connection` and `execute`, and parameter count in `request`, all in `pi-package/extensions/memory.ts`. Full findings, including experiments and tests, remain in `matis-check-retry.log`. No baseline comparison was run, so this report does not classify every finding as new or pre-existing.

## Build and environment

The Vite and backend/desktop build completed. Generated artifacts include `dist/ui/`, `dist/server/main.js`, `dist/cli/main.js`, and `dist/desktop/main.js`; see `diagnostics.log` for the file inventory.

Forge stopped while resolving make targets:

```text
Cannot make for deb, the following external binaries need to be installed: dpkg
```

This is an environment prerequisite failure, not a demonstrated memory source failure. No packaged Electron executable was verified. The conditional command was not run:

```sh
MATATO_PI_ELECTRON_PATH="$PWD/out/Matato Pi-linux-x64/matatoPi.bin" npm run test:electron
```

The post-make in-memory SQLite probe passed under Node `v26.13.0`, ABI `147`, SQLite `3.53.4`. No ABI rebuild was needed or attempted.

Vite warned that the minified JavaScript chunk was 529.12 kB, above its 500 kB advisory threshold. No dependency audit or install ran; dependency-advisory status and whether this chunk warning predates memory changes were not established. No dependency autofix was applied.

## Unverified items

Packaged Electron behavior, browser acceptance, real-model memory acceptance, and later concurrent edits remain unverified by this run. API-test completeness and per-test assertion quality were not independently audited. Other agents own those acceptance and test-writing tasks. Full repository verification still requires fixes for the stale test assertion, formatting, Matis findings or accepted policy exceptions, and the packaging prerequisite, followed by a fresh run on stable source.

## Final verification round 2 — 2026-11-05

Round 2 ran approximately 12:54–13:01 UTC after source and experiment agents finished. The source was not yet frozen or committed. Earlier failures above remain historical evidence, not current results. **Final verification is not fully green: packaged Electron has six failing tests, and the requested plain Node production-trial command fails module resolution.** No source fixes, test weakening, refactors, dependency installs, system packages, README edits, or commits were made in this round. The permitted `npm run format` ran once before checks; it covers configured source/test/config paths and excludes README. This section is the only documentation change made by this verification agent.

Logs and temporary audit scripts: `/tmp/memory-verification-round2/`. `results.tsv` records exact commands, UTC start times, integer elapsed seconds, and exit codes. Each command has a matching `<name>.log`; `run.sh` records the timeout wrapper. Initial independent checks ran concurrently. Root tests then ran alone to investigate failures without competing Matis and architecture scans.

### Gates and retained failures

| Command / log name | Exit | Result |
| --- | --- | --- |
| `npm run format` / `format` | 0 | Configured formatter completed on 355 files. |
| `npm run check` / `check` | 0 | Typecheck, lint, formatting, and architecture passed; architecture: 13 tests. |
| `npm test` / `tests` | 1 | Initial parallel run: two failures, described below. |
| `npm test` / `tests-retry` | 0 | Serial retry: 138 files passed, 1 skipped; 1,142 tests passed, 1 skipped. |
| `matis report -f .` / `matis-report` | 0 | 393 files, 45 modules, 211 types, 6,029 callables; zero circular-import groups and parse errors. |
| `matis check -f .` / `matis-check` | 0 | All checks passed, including experiment cleanup code and uncertainty tests. |
| `npm --prefix pi-package run check` / `pi-check` | 0 | Passed. |
| `npm --prefix pi-package test` / `pi-tests` | 0 | 68 tests passed. |
| `node --test experiments/memory/productionTrial/*.test.mjs` / `production-tests` | 1 | 19 passed; configuration test file failed during import. |
| `node --import tsx --test experiments/memory/productionTrial/*.test.mjs` / `production-tests-tsx` | 0 | 23 tests passed, including frozen 24-case hashes, runtime-file fingerprinting, and owned-process cleanup. |
| Old experiment focused tests / `old-experiments` | 0 | 26 passed, 1 skipped; exact four-file command in `results.tsv`. |
| `npm run make -- --targets=@electron-forge/maker-zip` / `make-zip` | 0 | Real Linux x64 application and ZIP produced. |
| `MATATO_PI_ELECTRON_PATH="$PWD/out/Matato Pi-linux-x64/matatoPi.bin" npm run test:electron` / `electron` | 1 | 11 passed, 6 failed. |
| `npm run rebuild:node` / `rebuild-node` | 0 | Node native-module ABI restored after Electron packaging/tests. |
| Targeted Node memory/API tests / `node-ready` | 0 | 5 files, 35 tests passed after ABI restoration. |
| ASAR/unpacked audit / `package-audit` | 0 | Memory extension and manifest present; experiments and model-weight paths absent. |

The initial root run failed `tests/architecture.test.ts` → `UI must not depend on backend folders` at its 60-second timeout. `tests/uiNavigation.test.tsx` → `opens the first agent automatically and reuses one conversation when switching agents` could not find heading `Review`. The unchanged full suite passed on the serial retry. Resource contention is plausible, but this run does not establish either failure's root cause. These failures were not hidden or fixed by increasing timeouts.

The initial combined experiment command also failed: 34 passed, 1 failed, 1 skipped (`experiment-tests.log`). Both that command and the explicit plain Node retry failed with `ERR_MODULE_NOT_FOUND`: `src/server/bootstrap.ts` imports `src/server/paths.js`, which plain Node could not resolve to the TypeScript source. Adding the installed `tsx` loader, without changing files or dependencies, passed all 23 production-trial tests. The literal requested command remains failing. Old focused tests covered `memory.test.mjs`, `agentTrialTools/memoryCore.test.mjs`, and `agentTrial/{tasks,audit}.test.mjs`; the skipped real MiniLM test still requires `MEMORY_TEST_EMBEDDINGS=1` and assets.

### Actual package evidence

Installed Forge help explicitly advertises `--targets [targets]`; the ZIP-only invocation therefore used supported syntax. No Electron asset install or explicit Electron rebuild was needed. Forge performed its normal native-dependency preparation. Build passed with the existing advisory about the 529.12 kB minified UI chunk.

Artifacts:

- Executable: `out/Matato Pi-linux-x64/matatoPi.bin`.
- ZIP: `out/make/zip/linux/x64/Matato Pi-linux-x64-0.2.0.zip`, 153,791,360 bytes.
- ASAR: `out/Matato Pi-linux-x64/resources/app.asar`, 100,652,722 bytes.

Installed ASAR CLI help and API exports were inspected before use (`asar-help.log`, `package-list.log`). The temporary assert-based `packageAudit.mjs` used the actual `listPackage` and `extractFile` exports. It verified `/dist/piPackage/extensions/memory.js` and `/dist/piPackage/package.json` in the archive; the manifest includes `./extensions/memory.js`. The unpacked extension exists and is nonempty (406,837 bytes); the unpacked manifest equals the archive manifest. Archive entries and recursively listed resource files contained no `experiments` path or `.gguf`, `.safetensors`, `.onnx`, `.pt`, or `.pth` weights. The unpacked Pi memory skill is also present. This audit checks package contents, not end-to-end packaged memory-tool execution.

The first-round default Debian make failure remains valid: `dpkg` is absent. Default `npm run make` was not retried. ZIP success does not prove Debian packaging. No fake prerequisites or global system installs were used.

### Electron blockers

The actual packaged app launched. Eleven tests passed, including headless backend launch, sandboxed persistence across restart, desktop/web data ownership, settings persistence, archived history, admitted-dialog completion, transcript updates, extension input, durable follow-up/abort, transcript scroll boundaries, and offline remote-startup recovery.

Six tests failed without any retry or source edits:

- `tests/electron/parity.spec.ts:289`: narrow CSS viewport; `#composer-action` remained clipped although reachable and within viewport (`parityFixture.ts:182`, call at `parity.spec.ts:308`).
- `tests/electron/remote.spec.ts:17`: workspace-selector isolation; launch fixture could not find either link `Desktop connections` or combobox `Workspace` (`desktopRemoteFixture.ts:25`).
- `tests/electron/remoteFailures.spec.ts:36`, `:57`, and `:90`: HTTP-error recovery, stalled-navigation Local return, and certificate rejection all stopped at the same missing workspace control in the launch fixture. These results do not demonstrate that the later recovery/certificate assertions failed.
- `tests/electron/workspaceLayout.spec.ts:3`: narrow-drawer keyboard accessibility; link `Manage bots` did not receive expected focus (`workspaceLayout.spec.ts:70`).

Full errors are in `electron.log`. Playwright retained per-test `error-context.md` and `trace.zip` under ignored `test-results/`; artifact paths appear in that log. No baseline Electron comparison ran, so these failures are not classified as new or pre-existing. They block a fully passing final repository verification.

### Cleanup and Node readiness

After Electron exited, `npm run rebuild:node` passed. Then `npx vitest run tests/apiMemory.test.ts tests/memory.test.ts tests/memoryRepository.test.ts tests/sessionsMemoryPermission.test.ts tests/sessionsMemoryUncertainty.test.ts` passed all 35 tests. A final in-memory `better-sqlite3` probe passed with Node `v26.13.0`, ABI `147`, SQLite `3.53.4` (`readiness.log`). No matching packaged-app, backend, browser-fixture, or production-trial processes remained in the final process scan. `out/` and `test-results/` are ignored; logs/scripts remain in `/tmp`. README had no diff.

Node API/memory tests and SQLite are ready for the waiting model runner. No chat service, full bot trial, real-model rerun, existing user data, or Notion access was started by this agent. At this point, frozen-source verification, Electron baseline comparison, and clarification of the plain Node invocation remained outstanding.

## Pre-feature Electron comparison and candidate commit

The isolated application baseline at `origin/main` produced the same eleven passing and six failing Electron tests, without retries. Scoped source/test/build/package diffs were empty and lockfile hashes matched. The normalized failure reports matched at all six assertions. This comparison found no new Electron failure from memory; it does not close the pre-existing coverage gaps. See `docs/memoryElectronBaseline.md`.

The production-runner protocol already documents `node --import tsx --test ...`, which passed all 23 tests. Plain Node without the required loader is unsupported; its retained failure is not evidence that the documented command fails. No import-resolution workaround or assertion change was introduced.

Candidate source is committed as `f404e82` after research commit `e51c1c4`. Draft PR: https://github.com/LeonFelipeCordero/matato-pi/pull/43. Source is cleared for real-model acceptance, not declared all-pass. Debian packaging remains blocked by missing `dpkg`; ZIP packaging and ASAR content verification passed. Frozen real-bot results will be recorded separately.
