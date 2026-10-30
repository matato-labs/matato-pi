# PR10 verification evidence

## Verdict and scope

**Local and Linux CI verification passed; not universal 1:1 parity proof.** This final follow-up maps all **136** acceptance gates in [parityChecklist.md](parityChecklist.md): **92 T (covered), 44 I (implemented/partial evidence), 0 O (established concrete failures)**. All source writers have finished. Independent safety review r7 and feature review r6 reported no additional concrete blockers in their reviewed scope; that does not close unverified acceptance clauses. Auth/access-management removal is intentional; retained account tables, bridge ownership, sender restrictions and private ingress are not exceptions.

Implementation commit `6d36e3d` is pushed to PR #10. Results below combine executed checks, inspected assertions and scoped independent reviews; local success is not remote CI certification, and counts are not parity proof.

**Archive mapping:** legacy production Elixir files moved unchanged to `legacy/elixir/`. Parent's final comparison found **219 archived files byte-identical to git HEAD, zero mismatches**, including original AGENTS/gitignore; the shared `pi-package` symlink is separate. Baseline `lib/`, `test/`, `config/`, `priv/`, `assets/`, `bin/`, Mix files and Elixir dotfiles resolve beneath that prefix. The original checklist inventory, line labels and historical results remain byte-for-byte unchanged; `pi-package/` and captured `tests/fixtures/` remain at the root. Parent stopped historical Phoenix PID **2497501**. Archival is not acceptance.

### Executed evidence

| Check | Result and scope | Evidence |
| --- | --- | --- |
| Legacy baseline `MIX_ENV=test mix precommit` | Historical **413 passed**, including LiveViews. Original warnings, long-temp failures and catalog remain unchanged in the checklist. | `/tmp/pr10Baseline.KK0n0o/precommit.log`; preserved baseline catalog |
| Final archived `legacy/elixir` precommit | **PASS, 413 tests** with `MIX_ENV=test mix precommit --max-cases 1`. Serial top-level execution isolates shared global fixtures; internal concurrency tests still run their workers. Optional Nostrum executable warnings and intentional busy-lock log remain: not warning-free. Earlier concurrent queue-lock failure remains historical, not the final result. | `/tmp/pr10FinalLegacy.log`; superseded failure `/tmp/piMigrationArchivedElixir.log` |
| Final root clean install | `npm ci` **PASS**. Deprecation/install-script-policy warnings remain in the log; subsequent real native build/tests passed. | `/tmp/pr10FinalInstall.log` |
| Clean-checkout CI correction | First remote run passed Atlas, archived baseline/differential and Pi tools; application tests exposed four fixture dependencies on an existing `dist/ui`. `application.test.ts` now supplies its own temporary UI directory. With **all of `dist` absent**, 2405 tests and check/Atlas pass; the remote rerun also passed at `f46e363`. Production code/packaged output unchanged. | [Initial CI run](https://github.com/LeonFelipeCordero/pi-bot/actions/runs/40978141492); `/tmp/pr10WithoutBuildTests.log`, `/tmp/pr10WithoutBuildCheck.log`, `/tmp/pr10WithoutBuildAtlasCheck.log` |
| Remote Linux CI | **All four checks PASS at `f46e363`**: application clean install/check, 2405 tests, make/native rebuild and 9 packaged Electron tests; Pi tools; archived baseline/differential; unchanged Atlas. This is Linux/fixture coverage, not native Windows/macOS or live-provider certification. | [Application/Pi tools](https://github.com/LeonFelipeCordero/pi-bot/actions/runs/40979260822), [legacy/differential](https://github.com/LeonFelipeCordero/pi-bot/actions/runs/40979260686), [Atlas](https://github.com/LeonFelipeCordero/pi-bot/actions/runs/40979260638) |
| Final root tests | **2405 passed, 1 opt-in legacy-contract skip, no expected failures**; 89 passed files plus one skipped. Opt-in differential was run successfully separately below. | `/tmp/pr10FinalTests.log` |
| Final root formatting/typecheck/lint/dependency-cruiser | **PASS** on settled source: formatting **258 files**, dependency-cruiser **130 modules/229 dependencies**, no violations. | `/tmp/pr10FinalCheck.log` |
| Final whole-project Atlas | Report and check **PASS**, limits unchanged. Prior cron complexity finding resolved; only the vendored ignore path moved with archival. | `/tmp/pr10FinalAtlasReport.log`, `/tmp/pr10FinalAtlasCheck.log` |
| Final Pi package checks | `npm ci --ignore-scripts`, check and **45/45 tests PASS**; **341-byte TMPDIR 45/45 PASS**. Three preview tests assert exactly **16,000 bytes plus exact footer/path**, not total <16,100. Production tools unchanged; redaction/private-file assertions retained. | `/tmp/pr10FinalPiInstall.log`, `/tmp/pr10FinalPiCheck.log`, `/tmp/pr10FinalPiTests.log`, `/tmp/pr10FinalPiLongTmp.log` |
| Adoption/rollback fixtures | Parent reports `parityAdoption.test.ts` passed for final Ecto and pre-agent schemas: nonempty all-table counts/rows, live WAL backup, integrity/FK, copied key/transcript/media, exact legacy decryption, remove/restore-original rollback. Source DB unchanged by adoption. | `tests/parityAdoption.test.ts`, `storage.test.ts`, `settings.test.ts`; prior `/tmp/pr10VerificationFixtures.log` |
| Final old/new HTTP differential | **29/29 request comparisons passed** in one separately enabled test: actual archived legacy Router vs Fastify, exact normalized body/status and four table counts. Positive bot/channel contexts are not the whole matrix. | `/tmp/pr10FinalContracts.log`; `tests/legacyContractParity.test.ts`; earlier `/tmp/piMigrationLegacyContract.log`, `/tmp/piMigrationArchivedContracts.log` |
| DB/operational diagnostics | **17 focused passes**: 12 real raw/Drizzle observer cases plus operations/application integration. Synchronous native execution and failed-preparation timings, counts/max/errors; no invented Ecto queue/decode/idle timings. Parent also reports **3 OTLP passes**; rotation **1/1 passed**. | `/tmp/piMigrationDiagnostics.log`, `/tmp/piMigrationLogRotation.log`; `tests/queryMetrics.test.ts`, `operationsTelemetry.test.ts`, `operationsRotation.test.ts` |
| Actual Pi 1.2.0 discovery | **Five RPC commands passed** with both dist and packaged outside-ASAR extensions: state, messages, commands, available models and thinking levels. No auth or prompts; not provider inference evidence. | `/tmp/piMigrationActualPi.log`, `/tmp/piMigrationPackagedPi.log` |
| Final Brave replacement checks | **Two PASS runs**, `http://127.0.0.1:4420`: initial shell; new conversation→fixture reply→Stop/offline→Resume→second fixture reply. Console **0 errors/0 warnings**, recorded HTTP all 2xx, no reported issues, `cleanupComplete:true`; parent inspected both screenshots. Earlier rename/basic stream and **9.59MB resync render** remain separate evidence. HTTP logs do not inspect WebSocket payloads. | `/tmp/pr10FinalBrowserInitial.log`, `/tmp/pr10FinalBrowserFlow.log`; prior `/tmp/piBrowserFlow.log`. Screenshot policy below; no retained Brave image assumed. |
| Final Linux make/package | **PASS**, including native dependency preparation. Rebuilt `out/Pi Bot-linux-x64/piBot`, parent-recorded UTC **2026-10-29T23:39:11.853Z**. ZIP: `out/make/zip/linux/x64/Pi Bot-linux-x64-0.2.0.zip`, **148,923,486 bytes**. | `/tmp/pr10FinalMake.log`; parent artifact metadata |
| Final stylesheet organization | Split the stylesheet into shell/conversation/settings/responsive files, each below 600 lines, without changing rule order. Rebuilt UI hashes are identical; **all 14 compiled files** match the already-tested packaged ASAR/unpacked output byte-for-byte. Check/tests/Atlas were rerun successfully. | Parent SHA256/ASAR byte comparison; `/tmp/pr10FinalBuild.log`, `/tmp/pr10FinalCheck.log`, `/tmp/pr10FinalTests.log` |
| Final packaged Linux Electron | **9/9 PASS** on that rebuilt binary, ephemeral loopback backend. Seven focused parity cases plus isolation/restart and default same-DB lease cases; **all nine PNGs inspected by parent**, retained under ignored `test-results/parityNative/`. Assertion boundaries below. | `/tmp/pr10FinalNative.log`; `tests/electron/{parity,desktop}.spec.ts`; `test-results/parityNative/` |
| Archive/source/CI-path check | Parent compared **219 files byte-for-byte to pre-cutover `5cbdfc0`, zero mismatches**; original Elixir AGENTS/gitignore included. Root README/TS AGENTS, Elixir CI archive paths and opt-in contract step updated; **three workflow YAML files parsed with `Bun.YAML`**. This is not a remote CI run. | Parent handoff; `legacy/elixir/`, `.github/workflows/` |
| Final root dependency audit | Current **Croner 11**, **0 vulnerabilities** reported; not clearance of archived legacy advisories or all supply-chain risks. | `/tmp/pr10FinalAudit.log` |
| Final focused reviews | Parent reports safety **r7 clear** and feature **r6 clear**, no additional concrete blockers. Feature review: **1829 scoped cron passes**, **243 actual Crontab comparisons across 2026–2029, zero differences**; writer: **1845 automation passes**, **1685 direct comparisons, zero differences**. Different scopes, not additive totals or exhaustive future-date proof. | Parent review/writer handoffs; `tests/automation{Dst,CronCompatibility,CronEdgeCases,CronSigned}.test.ts`, oracle fixtures and lifecycle suites below |

Native assertions now cover saved model/thinking defaults (`high`) across restart/new conversation; cold-start archived-agent rejection with draft retained and no admitted SQL turn; two intermediate streaming chunks before settlement; inline input reaching Pi; durable Alt+Enter follow-up across reload, abort cancellation in SQL, restored draft, then a fresh turn/restart with no old queued transcript. Layout checks use a **390×844 CSS viewport inside native Electron**, clipping/center hit-tests, visible keyboard focus and menu Escape focus return; they do **not** prove a physical window below its minimum size. Follow-bottom is asserted at **95px versus the 96px boundary**, with earlier reading position retained.

These are fixture RPC turns, not real-provider failures. Native console/network assertions are not comprehensive. The final Brave console/HTTP checks are scoped to the two flows above, not every error/settings workflow. An additional post-stylesheet-split Brave create→fixture reply→Stop check passed with zero console/HTTP errors (`/tmp/pr10FinalBrowserStyles.log`); its screenshot was inspected too. All three runs' Brave images, scenarios and isolated application data were removed through the runner cleanup policy after inspection. Nonsecret logs remain; native PNGs are retained locally, not durable CI attachments. The expanded settings/failure/dialog/layout flow has not been run in Brave. Counts do not close compound UI gates.

## Resolved findings and remaining acceptance limits

1. **AUTO07 covered locally:** Croner 11/public-API adapter retains the actual Matato scheduler/watcher. Runtime-clock and legacy-oracle assertions cover gap/fold skipping (Berlin/Lord Howe), delayed callbacks, DOM/DOW AND, sloppy ranges, aliases including `@secondly`, field-specific L/W/steps, negative zero and `+7L`/`+007L`. Invalid reloads retain schedules and normalization preserves original stored strings. Final feature review found no further concrete blocker within its tested dialect/calendar scope.
2. **OPS01 concrete blockers resolved; broader gate remains partial:** startup cancellation, quarantine/lease/SQLite retention, Pi and provider stop retries, HTTP handler drain, required `PiPort.close()` and single-flight discovery ownership now have regression assertions. Failed live-parent stop can retry; already-exited unconfirmed ownership stays fail-closed. Parent safety r7 is clear. Remaining limit: representative real-process/fixture failures are not a complete real kill sweep across every before/after-intent/effect boundary; desktop quit-failure and Windows taskkill are mocked, not native cross-platform observations.
3. **OPS03 covered locally:** final settled-tree dependency-cruiser and whole-project Atlas report/check pass with unchanged limits. Prior complexity blocker is resolved, not waived.
4. **OPS06 covered by Linux CI:** implementation and the clean-checkout fixture correction are pushed. All four remote checks passed at `f46e363`, including make/native rebuilding and all nine packaged tests. This closes the recorded CI gap, not the untested platform/provider or compound UI clauses.
5. **Other partial gates remain acceptance work:** HTTP01 lacks positive source-bound bot/channel comparisons and general-session startup in the differential. All 16 UI gates retain their named unobserved clauses; expanded desktop scenarios do not supply equivalent Brave or blocked legacy-browser flows. Windows/macOS native and live-provider behavior remain unverified. The gate map specifies the remaining data/security/session/RPC boundary matrices too.

### Reviewed regression evidence

The following fixes were inspected in source and assertions, not inferred from the aggregate pass count:

- Retained `docs/channels.md` and `docs/channelsMigration.md` document ordinary durable replies versus deliberate scheduled `messageSend`; `channelsReplyRecovery.test.ts`, `channelsTelegramIntegration.test.ts` and `application.test.ts` assert reply/recovery/send counts.
- `channelsDelivery.test.ts` isolates uncertainty by connection while retaining physical-destination aliases/reset fences inside one connection.
- `apiParity.test.ts` and `uiParity.test.tsx` cover single connect, revoked credential metadata and missing-agent navigation; `sessionsHints.test.ts` covers preadmission draft/error retention.
- `apiParity.test.ts` requests Pi's actual thinking-level command and checks rejection; `apiPagination.test.ts` plus `uiNavigation.test.tsx` cover 50-item paging beyond 100.
- `piWindows.test.ts` checks awaited delayed taskkill success/failure, single-flight explicit retry while the parent is live, and fail-closed ownership after an already-exited parent; this is mocked Windows, not native evidence.
- `apiLargeSnapshots.test.ts`, `uiResync.test.tsx` and `sessionsHints.test.ts` cover bounded invalidations, actual >8MiB history over HTTP plus real WebSocket, and retained editor/title hints.
- `piFramingParity.test.ts`, `pi.test.ts` and lifecycle/turn tests cover final EOF records, fatal malformed UTF-8, BOM preservation for JSON rejection, blank JSON rejection, bounded framing, quarantine and uncertain admission. The old PI02 mismatch is closed locally.
- `channels/providers/telegram.test.ts` uses fake clocks for fixed 1s success/5s repeated-error polling and provider 429 delay. `channelsDelivery.test.ts` asserts repeated outbound rate limits with only the legacy 1ms floor; prior local passes are in `/tmp/piMigrationQueuePolling.log` and `/tmp/piMigrationRetryContract.log`.
- `sessionOrdering.test.ts` checks every durable queue reader's timestamp/ID order with reverse insertion; `sessionConcurrentClaims.test.ts` releases two ready forked workers and asserts one admitted/one queued row. `botCompletionOrdering.test.ts` adds nine SQLite-backed tick/recovery/settlement cases for microsecond timestamp and BINARY-ID continuation ordering, one final result and no premature report/replay.
- `sessionsDeletion.test.ts` retains metadata/turns/transcript reservation through delayed or failed termination, fences concurrent registration/open/delete, checks reference preflight plus independent-connection FK race and failed-startup cleanup.
- `applicationShutdown.test.ts`, `applicationStartupShutdown.test.ts`, `applicationShutdownPersistence.test.ts` assert failed/pending cleanup retains ownership/SQLite, cancellation before acquisition starts no workers, explicit retry releases only confirmed ownership, and real forked parent death/marker-write failure cannot silently bypass quarantine or drop the lease. `serverShutdown.test.ts` and mocked `desktopShutdown.test.ts` cover early ownership and retry without forced exit.
- `applicationChannelShutdown.test.ts`, `applicationTelegramShutdown.test.ts`, `channelsShutdownOwnership.test.ts`, `httpLifecycle.test.ts` assert rejected/pending/late provider stops stay owned, held ACK and non-HTTP verification drain, completed/disconnected HTTP responses do not abandon live handlers, and fenced requests cannot enter new work.
- `applicationPiDiscoveryShutdown.test.ts` exercises actual Linux fixture children through success/error/silence/malformed output and denied termination: concurrent model requests share one child; failed cleanup blocks another discovery and preserves application lease/DB/quarantine; explicit successful retry releases it. Required `PiPort.close()` is wired into runtime shutdown. These assertions close identified ownership bugs, not every platform/crash boundary.
- `piDiagnostics.test.ts` covers the 8,193-byte credential-cut boundary, every chunk split, multiline/overlapping credentials, EOF, bounded overlong-line omission and safe durable turn/snapshot errors. Parent reports 77 focused passes across the diagnostic/framing/lifecycle regression set.
- `apiDiagnostics.test.ts` checks safe client errors and redacted internal operational failure logs. `queryMetrics.test.ts` observes actual native raw/Drizzle operations without SQL/parameters/errors in metrics; runtime/bootstrap wiring and HTTP diagnostics are asserted in `application.test.ts`. OTLP payload/failure and log rotation assertions now exist and passed at the recorded fixture boundary.

## Gate map

Paths in the test column are relative to **`tests/`**, except explicit `pi-package/` paths. Source paths are relative to repository root. Short filenames identify complete test files, not inferred coverage from their names: persisted state, rejected side effects, receipt counts and UI actions were inspected for the important recovery/security paths.

- **T — covered locally:** named assertions plus inspected implementation cover the gate at the stated fixture boundary; checklist checked. This is not live-provider or all-platform certification.
- **I — implementation/partial evidence:** replacement exists and related tests pass, but a stated clause or required runtime/CI observation remains unverified; checklist stays unchecked.
- **O — open failure:** an established concrete mismatch or failing acceptance check; checklist stays unchecked. None remains established in the final reviewed scope; this does not turn I gates into T.

### Database and security

| Gate | Status | Replacement evidence / remaining limit |
| --- | --- | --- |
| DB01 | T | `storage.test.ts`: physical DDL/index/constraint equality, in-place adopted root pages, drift rejection; captured-fixture self-check above connects SQL reference to legacy capture. |
| DB02 | T | `storage.test.ts`: retained auth/config/secrets/transcript rows and schema migration roots; `channelsReplyRecovery.test.ts` retains embedded part/attempt records. |
| DB03 | T | `settings.test.ts`, `storage.test.ts`: lazy singleton defaults/ID constraint; configuration stays separate. |
| DB04 | T | `agents.test.ts`, `automations.test.ts`, `sessions.test.ts`, `sessionsRepository.test.ts`, `storage.test.ts`: uniqueness, canonical aliases, global sources and admitted partial index. |
| DB05 | T | `storage.test.ts`, `channelsConnections.test.ts`, `channelsService.test.ts`: physical unique indexes, verified-bot ownership, event/binding/delivery dedup. |
| DB06 | T | `storage.test.ts`: standalone adoption rejected; original fields survive; migration transaction in `src/storage/database.ts` rolls back session/job changes. |
| DB07 | I | `storage.test.ts`: original ID/prompt/agent, new idle session and untouched source. Enabled/overlap/timestamp preservation exists in migration; exact before/after assertions for all fields absent. |
| DB08 | T | `parityAdoption.test.ts`, `storage.test.ts`, `scripts/adoptDatabase.ts`: actual nonempty all-table counts/rows, WAL-consistent backup, integrity/FK, legacy key decryption and transcript/media bytes. Both schema variants preserve source; copied assets/backup are restored after deleting originals and reread successfully. Synthetic fixture only; CLI does not automatically copy assets. |
| SEC01 | T | `settings.test.ts` and captured-fixture self-check: actual Plug XChaCha/AES envelopes, exact plaintext, name/AAD/key/ciphertext failure; missing key never saves plaintext. |
| SEC02 | I | `settings.test.ts`: key decoding, safe failures, encrypted replacement, metadata-only listings. Name/value validators inspected; complete 160/16,384 boundary matrix absent. |
| SEC03 | T | `pi.test.ts`, `piLifecycle.test.ts`: safe execution env and parent unchanged; `src/pi/index.ts` discovery independently uses same sanitizer without session/bridge context. |
| SEC04 | I | `piLifecycle.test.ts`, `serverSecurity.test.ts`, `apiInternal.test.ts`: generation/session authority and stop revocation. Exit/failure revoke path inspected; two independent live children with one crashing not directly asserted. |
| SEC05 | I | `serverSecurity.test.ts`, `apiEvents.test.ts`, `electron/desktop.spec.ts`: loopback, hostile Host/Origin rejection and packaged isolation. Full malformed-Host/hostile WebSocket-upgrade matrix absent. |
| SEC06 | T | `sessions.test.ts`, `sessionsDeletion.test.ts`, `automations.test.ts`, `apiCatalog.test.ts`: exact reference preflight/FK-race error, retained files/history, metadata and reservation retained until confirmed stop; failed stop cannot admit a second writer. |
| SEC07 | I | `sessions.test.ts`, `sessionsRecovery.test.ts`, `apiSessions.test.ts`: aliases, escape, takeover, missing/malformed branch/history. Directory, malformed metadata ID and all canonical-path races not exhaustively asserted. |
| SEC08 | T | `apiDiagnostics.test.ts`, `operations.test.ts`, provider tests and `pi-package/tests/channels.test.ts`: safe errors, redaction/private output, standard and long-path preview checks. `piDiagnostics.test.ts` asserts every byte split, truncation boundary/overlong omission and actual child stderr through durable errors/snapshots without credential suffixes. |

### HTTP, agents and session identity

| Gate | Status | Replacement evidence / remaining limit |
| --- | --- | --- |
| HTTP01 | I | API suites plus `legacyContractParity.test.ts`: final separate opt-in run passes 29 actual archived Router/Fastify comparisons of normalized IDs/timestamps, status/body and four table counts. Positive source-bound bot/channel sends/status/actions and general-session startup remain outside the differential; whole matrix incomplete. |
| HTTP02 | I | API suites, `uiApi.test.ts`, Pi package tests cover malformed shapes, byte limits, dedup and no redirect/retry. `httpLifecycle.test.ts` adds disconnected-client handler drain and shutdown-fence rejection before work. Duplicate/array queries and the complete failed-request/no-side-effect matrix remain incomplete. |
| HTTP03 | T | `application.test.ts`, `uiParity.test.tsx`, `uiSettings.test.tsx`; explicit allowlisted page routes in `src/server/bootstrap.ts`, shared router in `src/ui/App.tsx`; auth routes intentionally omitted. |
| HTTP04 | T | `application.test.ts` and explicit page/API registration: removed automation/run/channel/webhook/auth routes have no replacement registration. |
| AG01 | T | `agents.test.ts`: trim/case-sensitive uniqueness, failed edit preservation, broadcasts and active/archive catalog. |
| AG02 | T | `agents.test.ts`: whitespace, null/trim, instruction byte bounds, avatar and all thinking levels; `src/domain/agents/index.ts` validators. |
| AG03 | T | `agents.test.ts`, `sessionsRecovery.test.ts`, `automations.test.ts`: stale profile/archive safety, live reuse, blocked archived restart/execution, retained history. |
| SS01 | I | `sessions.test.ts`, `piLifecycle.test.ts`, `application.test.ts`, `sessionsDeletion.test.ts`: empty header, IDs, startup cleanup and retained ownership when cleanup fails. Application startup cancellation is separately asserted. Full lazy failed-header retry/cwd failure matrix remains unverified. |
| SS02 | I | `sessions.test.ts`, `apiSessions.test.ts`: metadata-only registration and aliases/takeover. Concurrent independent registrations and all name/default coercions need focused assertions. |
| SS03 | I | `sessions.test.ts`, `apiPagination.test.ts`, `uiNavigation.test.tsx`: scopes/search/paging beyond 100 at 50/page. Literal SQL wildcard input and exact clamp boundaries not explicitly exercised. |
| SS04 | I | `sessions.test.ts`, `apiSessions.test.ts`: pin/activity/rename protection. Equal activity/pin timestamps and all forbidden metadata mutations not fully asserted. |
| SS05 | I | `sessions.test.ts`: six-word automatic general title; source/custom-name guards in `service.ts`. Explicit/custom/external/blank title cases lack full regression matrix. |
| SS06 | I | `service.ts` single-flight openings, canonical writer guard and 10/60s failed-attempt budget; `sessions.test.ts` alias reuse. Simultaneous open and exhausted-budget assertions absent. |
| SS07 | T | `sessionsTurns.test.ts`, `sessionsAbort.test.ts`, `sessionsRecovery.test.ts`, `sessionsDeletion.test.ts`: stop-before-release, full/partial queue cancellation, uncertain failed stop, retained deletion metadata/reservation and Linux descendant termination. Application-wide propagation bugs are now covered by shutdown suites; OPS01 retains broader crash/platform observation limits. |
| SS08 | I | `sessionsRecovery.test.ts`, `src/storage/transcripts.ts`: leaf/model/thinking replay, cycle/duplicate/missing-parent/identity rejection. V1/V2 fixtures and branch-specific tool replay not fully asserted. |
| SS09 | I | `sessions.test.ts`, `sessionsTurns.test.ts`, `transcripts.ts`: missing history retained and interrupted no-replay. Exact 32MiB boundary and automation-only root denial lack dedicated tests. |

### Pi and durable turns

| Gate | Status | Replacement evidence / remaining limit |
| --- | --- | --- |
| PI01 | I | `piLifecycle.test.ts`, `application.test.ts`, final packaged smoke: RPC args/bridge/extensions and shared cwd; final make/native rerun passed. Earlier actual Pi 1.2.0 five-command discovery passed with dist and packaged outside-ASAR extensions. Complete inherited agent instructions/model argv assertions remain unverified; discovery is not an inference test. |
| PI02 | T | `piFramingParity.test.ts`, `pi.test.ts`, `piLifecycle.test.ts`, `sessionsTurns.test.ts`: final unterminated response/event before exit, fatal corrupt/truncated UTF-8, BOM retained for JSON rejection, blank/nonobject/invalid JSON, wire-byte bounds and quarantine/uncertain turn. Old final-record/replacement-character mismatches fixed. |
| PI03 | I | `piLifecycle.test.ts`, `sessionsState.test.ts`: correlation/timeouts and nonfatal rejection; discovery ordering in `service.ts`. Fatal state/messages vs nonfatal commands and unknown/late response matrix incomplete. |
| PI04 | I | Lifecycle/turn/Windows suites plus `applicationPiDiscoveryShutdown.test.ts` cover timeouts, failed spawn, retained uncertainty and awaited/retryable cleanup; already-exited unconfirmed parent stays fenced. `piDiagnostics.test.ts` asserts 8KiB bounded/redacted memory-only stderr through actual child exit. Complete idle/startup exit-classification matrix remains unverified; Windows is mocked. |
| PI05 | I | `pi.test.ts`, `uiSettings.test.tsx`, `applicationPiDiscoveryShutdown.test.ts`: no-session discovery/current missing option, real fixture-child timeout/error/malformed cleanup, concurrent single-flight and retained failed-stop ownership. Actual Pi 1.2.0 dist/packaged discovery passed without prompts/auth. Dedicated oversized-response/early-exit discovery cases remain unverified. |
| PI06 | T | `sessionsState.test.ts`, `sessionsTurns.test.ts`, `uiTranscript.test.ts`: indexed streams, tool replacement, long history, 24KB fanout vs uncapped durable output. |
| PI07 | I | `sessionsState.test.ts`, `sessionsTurns.test.ts`, `uiTranscript.test.ts`: settled-only completion, queues, interrupted history and failed messages. Discovery compaction precedence/error hydration combinations not all asserted. |
| PI08 | T | `apiEvents.test.ts`, `apiLargeSnapshots.test.ts`, `uiResync.test.tsx`, `sessionsHints.test.ts`: gaps/duplicates/unsubscribe, serialized HTTP resync, bounded large-history invalidations and stale-response fencing on real WebSocket. |
| PI09 | I | `sessions.test.ts`, `uiComponents.test.tsx`, `uiConversation.test.tsx`, `sessionsHints.test.ts`: stale ID, confirm/select/editor, hints. Input timeout/cancel and five-notice bound not completely asserted. |
| TURN01 | I | `sessionsTurns.test.ts`, API schema tests: limits/base64/empty/images; validators in `turns.ts`. Full MIME/null/extra-field/14MB aggregate boundary matrix incomplete. |
| TURN02 | T | `sessionsTurns.test.ts`, `sessionsRecovery.test.ts`, `botMessagesSourceKeys.test.ts`: persist-before-write, exact durable dedup and conflict ownership/no reexecution. |
| TURN03 | T | `sessionsRepository.test.ts`: held writer lock/busy/non-lock failure behavior; `sessionConcurrentClaims.test.ts` races two forked processes and asserts exactly one admitted row. Follow-up run passed. |
| TURN04 | T | `sessionsTurns.test.ts`, `sessionsState.test.ts`, `sessionsRecovery.test.ts`: queued/accepted/running/waiting/settled state and current durable result before event hooks. |
| TURN05 | I | `sessionsTurns.test.ts`, `botMessages.test.ts`, `src/domain/sessions/turns.ts`: missing/handled/error results and no stale answer. Direct length/deferred/aborted stop-reason matrix not complete. |
| TURN06 | T | `sessionsTurns.test.ts`, `sessionsRecovery.test.ts`, `sessionsAbort.test.ts`: uncertainty reservation, scanner no replay, cancellation preserves later non-web work; Linux tree kill plus mocked Windows failures. |
| TURN07 | T | `sessionsTurns.test.ts`, `botMessagesRecovery.test.ts`: only explicit rejection retries same durable row; handled/ambiguous outcomes refused. |
| TURN08 | T | `sessionsRecovery.test.ts`: waiter release/progress; `sessionOrdering.test.ts`: every queue reader uses equal-time ID tie-break despite reversed insertion. Follow-up run passed. |

### Automations and bot messaging

| Gate | Status | Replacement evidence / remaining limit |
| --- | --- | --- |
| AUTO01 | T | `automations.test.ts`, `apiCatalog.test.ts`: atomic session+job, immutable ownership, ignored forged session, duplicate/invalid rollback. |
| AUTO02 | T | Same suites and `pi-package/tests/automations.test.ts`: enabled true/overlap false, explicit false and partial updates. |
| AUTO03 | T | `automations.test.ts`, `apiCatalog.test.ts`: exact output keys; removed execution options are not executable. |
| AUTO04 | I | `application.test.ts`, `automations.test.ts`, `sessionsRecovery.test.ts`: real fixture RPC and persistent session after runs/deletion. All lazy-start rejection/restart/inheritance combinations not separately proven. |
| AUTO05 | T | `uiConversation.test.tsx`: selected-agent disabled job links directly to persistent conversation; no other-agent/run-page navigation. |
| AUTO06 | T | `automations.test.ts`, `application.test.ts`, `sessions.test.ts`: deletion retains history/active work, rename retains session, reference guard, archived execution blocked. |
| AUTO07 | T | `automations.test.ts`, `automationDst.test.ts`, `automationCronCompatibility.test.ts`, `automationCronEdgeCases.test.ts`, `automationCronSigned.test.ts`: actual Matato/Croner runtime clock, overlap/reload, Berlin/Lord Howe gap/fold skip, delayed planned-time filtering, DOM/DOW AND, aliases/ranges/L/W/steps, negative zero and `+7L`/`+007L`. Stored expressions retained, invalid reload atomic; legacy-oracle comparisons above have zero differences within tested 2026–2029 calendars. |
| AUTO08 | T | `automations.test.ts` exercises vendored real scheduler/watcher via injected loader/runner; `runtime.ts` DB adapter and `matato/PROVENANCE.md` identify upstream commit. No JSON/print/hooks fallback. Redistribution permission is owner's responsibility. |
| AUTO09 | T | `pi-package/tests/automations.test.ts`, `apiCatalog.test.ts`: current-agent guard, enabled default, update ownership/204 and verbatim explicit-message prompt storage. |
| BOT01 | T | `botMessages.test.ts`, `botMessagesEdges.test.ts`: active source, scoped discovery, ambiguous/self/archive/duplicate/invalid batch atomicity. |
| BOT02 | T | `botMessages.test.ts`, `apiValidation.test.ts`: Unicode/option bounds, unsupported fields, strict booleans/thread/reply restrictions. |
| BOT03 | T | `botMessages.test.ts`: generation roots, ancestor rejection, parent links, depth/tree budget and duplicate receipt at full budget. |
| BOT04 | T | `botMessages.test.ts`, `botMessagesEdges.test.ts`: rework/dedup, standing/new/standing history, deleted thread replacement and recipient contention. |
| BOT05 | T | `botMessages.test.ts`, `botMessagesIntegration.test.ts`: recipient prompt/provenance and separate agent runtime; no source history reads or implied consult permission. |
| BOT06 | T | `botMessages.test.ts`, `botMessagesRecovery.test.ts`, `botCompletionOrdering.test.ts`: child/report waiting, current output, explicit failures; nine real-SQLite cases prevent premature completion under microsecond/BINARY-ID continuation ordering across tick/recovery/settlement. |
| BOT07 | T | `botMessagesRecovery.test.ts`, `botMessagesActivity.test.ts`: TTL/watchdog, generation-scoped throttled activity and no replay. |
| BOT08 | T | `botMessagesIntegration.test.ts`, `botMessages.test.ts`, `botMessagesEdges.test.ts`: durable untrusted result, parent wait and reply-none no wake. |
| BOT09 | T | `botMessagesRecovery.test.ts`, `botMessagesSourceKeys.test.ts`: sending reconciliation, uncertain no replay, same-turn rejection retry, handled continuation and cumulative wake limit. |
| BOT10 | T | `botMessagesRecovery.test.ts`, `botMessagesRepository.test.ts`: worker restart reconnect/captured result and full-runtime interruption without child replay. |
| BOT11 | T | `botMessages.test.ts`, `botMessagesEdges.test.ts`, `apiInternal.test.ts`: deleted/stopped source fencing and scoped receipts/threads; no polling prerequisite. |

### Channel connections, admission and commands

| Gate | Status | Replacement evidence / remaining limit |
| --- | --- | --- |
| CH01 | I | `channelsConnections.test.ts`, `apiInternal.test.ts`: disabled/default/exact-sender guard. Legacy transport rejection and malformed string IDs inspected; full low-level coercion/mode matrix unasserted. |
| CH02 | T | `channelsConnections.test.ts`, `uiSettings.test.tsx`, `apiParity.test.ts`: token storage/reuse, deduplicated exact IDs, canonical integration, cleared legacy fields; credential metadata reflects deletion. |
| CH03 | T | `channelsConnections.test.ts`, `uiSettings.test.tsx`, `uiParity.test.tsx`: invalid save leaves authority, credential failures safe/cleared, save does not reconnect twice. |
| CH04 | T | `channelsConnections.test.ts`, `channels/providers/{telegram,discord}.test.ts`: verified bots, midflight fingerprint change, unique owner including alias secret. |
| CH05 | T | `channelsConnections.test.ts`, `channelsLifecycle.test.ts`, `channelsRecovery.test.ts`: adapter stop, epoch/binding retirement, token replacement and delayed stale notification fencing. |
| CH06 | T | `channelsConnections.test.ts`: pinned different-bot denial vs intentional integration replacement; same-bot reconnect invalidates old epoch. |
| CH07 | T | `channelsService.test.ts`, `channelsAdmissionSafety.test.ts`: atomic event/cursor dedup and revalidation around asynchronous authority checks. |
| CH08 | T | `channelsService.test.ts`, `channelsDeliveryLifecycle.test.ts`: Telegram/DM isolation, shared guild thread and admitted-authority vs later allowlist edits. |
| CH09 | T | `channelsAdmission.test.ts`, `channelsAdmissionRouting.test.ts`, `channelsAdmissionSafety.test.ts`: four workers, per-binding ordering, unrelated progress and controls bypass. |
| CH10 | T | `channelsAdmission.test.ts`, `channelsAdmissionSafety.test.ts`, `channelsRecovery.test.ts`: persisted reservation/source reconciliation, orphan cleanup and uncertain no replay. |
| CH11 | T | `channelsAdmissionCommands.test.ts`: exact command/arguments, information-only, bounded stop/reset, late admission fence and retained history. |
| CH12 | T | `channelsAdmissionSafety.test.ts`, `channelsMediaLifecycle.test.ts`, `channelsDeliveryLifecycle.test.ts`: late-await cancellation and stale authority, persisted safe terminal states. |

### Discord and Telegram

| Gate | Status | Replacement evidence / remaining limit |
| --- | --- | --- |
| DC01 | T | `channels/providers/gateway.test.ts`: identify/intents, heartbeat/resume/cursor, bounded reconnect/backlog and credential/stop fencing. Transport mocked, no real gateway. |
| DC02 | I | `channels/providers/discord.test.ts`: provider identities, stable create and sequence-sensitive events. Old content-hash ledger compatibility exists in ingress; adopted legacy-hash duplicate not explicitly tested. |
| DC03 | T | `channels/providers/discord.test.ts`, `channelsRecovery.test.ts`, `channelsAdmissionRouting.test.ts`: mention/thread/DM routing and conversation receipt before first turn. |
| DC04 | T | Same provider/service suites: shared allowed thread, real guild/channel checks, unauthorized rejection and per-sender DM. |
| DC05 | T | `channels/providers/discord.test.ts`, `channelsRecovery.test.ts`: deterministic exact thread lookup/create/race, wrong receipt denied, no parent fallback. |
| DC06 | T | `channelsRecovery.test.ts`, `channelsAdmissionRouting.test.ts`, `channels/media/ingress.test.ts`: interrupted create reconciliation, control fencing and original attachment source channel. |
| DC07 | T | `channels/providers/interactions.test.ts`, `channels/providers/discord.test.ts`: ACK before admission, unsupported/autocomplete handling and token-free events. |
| DC08 | I | `channels/providers/interactions.test.ts`: expiry/prestart/unauthorized/ambiguous ACK no retry. 2048 saturation and exact 2.5s/3s edges not separately asserted. |
| DC09 | T | `channels/providers/discord.test.ts`, delivery tests: exact threads, mentions disabled, reaction escaping, payload/receipt bounds, safe 4xx/429/ambiguity and no retry. |
| TG01 | T | `channels/providers/telegram.test.ts`, `channelsTelegramIntegration.test.ts`: sorted updates, durable cursor before next poll, failed-admission stop and ignored update advance. |
| TG02 | T | `channels/providers/telegram.test.ts`: fake-clock repeated errors stay at 5s, success at 1s, valid provider 429 delay honored; persisted cursor/restart, stale lifecycle and in-flight cancellation covered. Old escalating-backoff/clamped-delay mismatch fixed; no live Telegram polling performed. |
| TG03 | T | `channels/providers/telegram.test.ts`: authenticated sender/callback/channel actor, topic/caption/group and no forwarded impersonation. |
| TG04 | T | `channels/providers/telegram.test.ts`, `channelsDelivery.test.ts`: plain topic text, surrogate-safe parts, valid receipt and terminal ambiguity/connection cooldown. |
| TG05 | T | `channelsService.test.ts`, `channels/providers/telegram.test.ts`: durable authorized ACK reservation, once-only/uncertain behavior and no persisted token. |
| TG06 | T | `channels/providers/telegram.test.ts`, `channels/media/ingress.test.ts`: largest photo/media identities, bounded matching getFile and unsafe-path rejection. |

### Media and durable delivery

| Gate | Status | Replacement evidence / remaining limit |
| --- | --- | --- |
| MED01 | T | `channels/media/{ingress,store,worker}.test.ts`: attachment/combined/per-file/storage limits, received-byte cap, two jobs and total deadline. |
| MED02 | T | `channels/media/store.test.ts`: private opaque files, registration before exclusive write, traversal/symlink/nonregular/quota guards. |
| MED03 | T | `channels/media/{ingress,transport,https}.test.ts`: exact CDN/source identity, deceptive URL/DNS/redirect denial and cancellation. |
| MED04 | T | `channels/media/{ingress,bridge,transport,https}.test.ts`: current-token guarded getFile, safe derived path, no URL/path authority and bounded no-retry transport. |
| MED05 | T | `channels/media/ingress.test.ts`: byte sniffing, PNG/JPEG/WebP inline vs GIF/document/large-image retained artifact, forged MIME ignored. |
| MED06 | T | `channels/media/{store,bridge,worker}.test.ts`: ownership before bytes, rejected registration no file, successful retained documents survive restart. |
| MED07 | T | `channels/media/{ingress,worker,bridge}.test.ts`: partial cleanup, cancellation/death/recovery, failed deletion ownership retained for retry and unrelated files preserved. |
| MED08 | T | `channelsAdmissionRouting.test.ts`, `channelsAdmissionSafety.test.ts`, media worker tests: blocked media cannot hold controls; no stale dispatch, failed input gets information not false execution. |
| OUT01 | T | `channelsService.test.ts`, `channelsDeliveryLifecycle.test.ts`, `apiInternal.test.ts`: observed verified exact route, standalone bridge and caller scope. |
| OUT02 | T | `channelsService.test.ts`, `apiInternal.test.ts`: durable exact-key dedup, conflict and cross-caller hiding; explicit epoch/route snapshot. |
| OUT03 | T | `channelsDeliveryLifecycle.test.ts`, `channelsRecovery.test.ts`: rechecked credentials/epoch, explicit route replacement vs stale bound reply. |
| OUT04 | T | `channelsDelivery.test.ts`, `channelsReplyRecovery.test.ts`: persisted attempt before transport, parts/receipt restart, Unicode split and adopted unsent remainder only. |
| OUT05 | T | Same suites plus `channelsDeliveryLifecycle.test.ts`: lost receipts/timeouts/task cancellation become uncertainty, adopted interrupted replies never replay. |
| OUT06 | T | `channelsDelivery.test.ts`, `channelsDeliveryLifecycle.test.ts`: physical aliases/reset fencing, multipart ordering, per-connection uncertainty lanes and connection-wide cooldown. Repeated rate-limit attempts honor supplied delay with only legacy 1ms floor; failed cooldown persistence cannot leave an unfenced retry. |
| OUT07 | T | `channelsDeliveryLifecycle.test.ts`: eight sends, at most two held reactions, bounded stop and preserved reply capacity. |
| OUT08 | T | `channelsAdmissionRouting.test.ts`, `channelsService.test.ts`, provider tests: started-only reactions, terminal outcome, no preexecution/uncertain fabricated success. |
| OUT09 | T | `channelsDeliveryLifecycle.test.ts`: reaction 429/ambiguity terminal without reply fence/cooldown, stale suppression and admitted authority. |
| OUT10 | T | `channelsDeliveryLifecycle.test.ts`, `apiValidation.test.ts`: native action/alias rejection, including old config; internal conversation create remains separate. |

### UI and operations

UI component tests run in jsdom with mocked API unless noted. Native `electron/parity.spec.ts` assertions and parent-inspected screenshots now add layout/focus/paint observations, but only for the recorded cases. Every compound UI gate below still has unverified clauses; none is closed by the nine-test count.

| Gate | Status | Replacement evidence / remaining limit |
| --- | --- | --- |
| UI01 | I | `uiConversation.test.tsx`, `uiNavigation.test.tsx`, Brave/Electron smoke: scope/direct automation links/empty general flow. Rail/menu equivalence on both viewports not fully observed. |
| UI02 | I | `uiSettings.test.tsx`, `uiParity.test.tsx`, packaged create-agent smoke: validation/archive/missing-ID/history. Full edit/archive/optional override flow not run natively in both products. |
| UI03 | I | `uiNavigation.test.tsx`, `apiPagination.test.ts`, native rename: 50/page beyond100 and pin/archive filters. Native multi-page/search/agent-reset combinations unverified. |
| UI04 | I | `uiConversation.test.tsx`, session API/domain tests: inline confirmation and reference protection. Native active-vs-other deletion/navigation with missing transcript unverified. |
| UI05 | I | `uiNavigation.test.tsx` plus native `electron/parity.spec.ts`: 390×844 CSS viewport, key controls unclipped/hit-tested, visible Tab focus and menu Escape focus return. Physical window below minimum, long-name/content combinations, backdrop dismissal and equivalent Brave walkthrough remain unverified. |
| UI06 | I | `uiConversation.test.tsx`, `apiParity.test.ts`, `sessionsHints.test.ts` cover Enter/Alt/IME/Shift. Native `electron/parity.spec.ts` Send, Alt+Enter queue and cold-start failure assert retained draft/no admitted SQL turn across reload. Native immediate steering, Shift/IME and full byte-boundary/keyboard matrix remain unverified. |
| UI07 | I | `uiConversation.test.tsx`, `uiTranscript.test.ts`, `composer.tsx`: slash filtering/insertion/suffix and IME. Arrow wrap/Escape/no-match and every runtime submission mode not all exercised together. |
| UI08 | I | `uiConversation.test.tsx`, `sessionsAbort.test.ts`, `electron/parity.spec.ts`: native durable Alt+Enter follow-up→reload→abort, SQL cancellation, draft restore, fresh turn/restart without queued transcript replay. Basic smoke covers Stop/Resume. Combined steering+follow-up ordering, Escape-triggered abort and equivalent Brave race remain unobserved. |
| UI09 | I | `uiComponents.test.tsx`, `uiTranscript.test.ts`, `sessionsState.test.ts`: safe Markdown/code, work grouping/tool omissions and expanded state. `electron/parity.spec.ts` shows first/second chunks in open disclosure while SQL is running, then final reply/completion. Tool partials and disclosure preservation across reconnect remain unobserved natively. |
| UI10 | I | `uiComponents.test.tsx`, `uiTranscript.test.ts`: copy success/failure, skill collapse, untrusted peer/fallback. OS clipboard and every visible work-text button not exercised in native smoke. |
| UI11 | I | Native `electron/parity.spec.ts` proves follow at 95px, no jump at 96px with new messages, and narrow core model/thinking controls. Component/recovery tests cover errors/interruption. Native failed-assistant reconnect/banner and long model labels remain unverified; CSS viewport is not subminimum physical-window evidence. |
| UI12 | I | `apiParity.test.ts`, `uiSettings.test.tsx`, `uiComponents.test.tsx`: Pi-specific levels/rejection, offline no-discovery and retained unavailable model. Native async selection/error flow not run. |
| UI13 | I | `uiComponents.test.tsx`, `uiConversation.test.tsx`, `uiResync.test.tsx`, `uiParity.test.tsx`: dialogs/hints/unsubscribe/stale-response fences. `electron/parity.spec.ts` inline input proves waiting SQL/runtime state, response reaches fixture Pi and completes. Native select/confirm/editor, cancellation/timeout and navigation stale-response matrix remain unobserved. |
| UI14 | I | `uiSettings.test.tsx`, `uiParity.test.tsx`, `settings.test.ts`: unsaved discard and write-only UTC metadata/delete confirm. `electron/parity.spec.ts` model/thinking save persists `high` across restart and supplies new-conversation defaults. Full invalid-save/secrets/section-navigation workflow and equivalent Brave case remain unobserved. |
| UI15 | I | `uiSettings.test.tsx`, `uiParity.test.tsx`, API/provider tests: exact IDs, cleared token, missing-credential state, single connect. Native integration-switch/error UX not observed. |
| UI16 | I | Final `electron/{desktop,parity}.spec.ts` **9 native passes** on rebuilt Linux binary; nine inspected retained PNGs and SQL effects. Final Brave shell/conversation→Stop→Resume→second reply passed with clean console/HTTP; prior 9.59MB resync remains separate. Expanded same-flow web settings/failure/dialog comparison and comprehensive native diagnostics/quit-failure observation remain missing; desktop quit-failure test is mocked. |
| OPS01 | I | Session/channel/bot/media recovery plus application startup/shutdown/persistence, provider/discovery shutdown and `httpLifecycle.test.ts` cover ownership/no-replay, DB/lease/quarantine retention, drain and explicit retry; real Linux child/parent tests included. Known propagation bugs resolved, independent safety r7 clear. Complete real kill sweep across every intent/effect boundary and native Windows/macOS/desktop quit-failure remain unverified (`piWindows.test.ts`/`desktopShutdown.test.ts` are mocked). |
| OPS02 | T | `queryMetrics.test.ts` (12 observer cases), `application.test.ts`, operations/API diagnostics suites: actual raw/Drizzle execution count/time/max/errors and failed-preparation timing wired to HTTP diagnostics, safe logs and runtime health. `operationsTelemetry.test.ts` checks OTLP payloads/export failures; `operationsRotation.test.ts` checks five archives/redaction. Blank endpoint disables export; runbook documents defaults. No Ecto pool/decode/idle metric equivalence claimed. |
| OPS03 | T | Final `npm run check` passes dependency-cruiser (130 modules/229 dependencies); bootstrap/layer ports inspected. Final whole-project Atlas report/check passes after writers finished; no limit changes, only vendored ignore-path relocation. Evidence: `/tmp/pr10FinalCheck.log`, `/tmp/pr10FinalAtlasReport.log`, `/tmp/pr10FinalAtlasCheck.log`. |
| OPS04 | T | All three `pi-package/tests/*.test.ts` suites: final clean install/check, **45 standard-path passes** and **45 long-path passes**. Assertions preserve 14 tool names/contracts, scoped headers, loopback/PORT, cancellation/redirect/no mutation retry. |
| OPS05 | T | `pi-package/tests/channels.test.ts`: finite schemas/Anthropic conversion, exact host request key, redaction/private overflow files; final 341-byte TMPDIR **45/45**. Three assertions require exactly 16,000 preview bytes plus exact footer/path, not total <16,100; production tools/security assertions unchanged. Original failing baseline preserved. |
| OPS06 | T | Final local clean root/Pi-package installs, strict check/format/lint/dependency-cruiser, 2405 tests plus separate 29-request differential, Atlas, audit 0, serial archived 413-pass precommit, make/native dependency preparation and 9 native tests all pass. Archive paths/workflows updated; 219 originals match pre-cutover `5cbdfc0`. All four remote Linux checks passed at `f46e363`, including 2405 tests, make and 9 packaged tests; links above. Archived Mix/BEAM CI remains as reference validation. Native Windows/macOS are not claimed. |

## Platform and external-service limits

**Native Linux tested; Windows/macOS native not tested.** Windows tree cleanup and desktop quit-failure have mocked assertions, not native failure-injection evidence. Actual Pi 1.2.0 discovery is real, but **provider inference/sandbox/network behavior was not exercised live**: replies and Discord/Telegram transports are fixtures. **Old browser full interactions remain blocked by runner post-login ref parsing** (`f1e30` versus supported `e30`); baseline and final **413-pass legacy runs include LiveViews**, not a completed legacy browser interaction run. Expanded Brave workflows remain unverified. Zero O gates means no established concrete failure in the reviewed scope, not universal parity or closure of the 44 I gates.
