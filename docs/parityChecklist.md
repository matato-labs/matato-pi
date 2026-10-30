# PR10 acceptance and legacy baseline evidence

## Status and rules for this checklist

Baseline inspected/executed: `5cbdfc0775bc25495fc13100797111b455872f4c`, including the agent-automation behavior required by `docs/electronMigrationPlan.md`. This document is an **acceptance gate, not a declaration of universal TypeScript parity**. A passing legacy test does not prove that its replacement exists.

**Final replacement audit (local and Linux CI):** [desktopVerification.md](desktopVerification.md) maps all **136 gates** to assertions, implementation and remaining limits: **92 T (covered), 44 I (implemented/partial evidence), 0 O (established concrete failures)**. Checked boxes mean T at fixture boundaries, not live-provider/all-platform certification; I remains unchecked. Zero O does not close missing proof. The gate map, not historical “N pending” catalog labels, is current replacement status. All source writers finished; independent safety r7 and feature r6 report no additional concrete blockers in their reviewed scope.

Final parent evidence: clean root install/check (259 formatted files, 130 modules/229 dependencies), **2407 tests passed plus one opt-in skip**, separate actual **29-request legacy Router/Fastify differential passed**, Atlas report/check passed with unchanged limits, root audit **0**, clean Pi-package install/check/**45 tests** plus **45 with 341-byte TMPDIR**, archived `MIX_ENV=test mix precommit --max-cases 1` **413 passed**, make/native dependency preparation and packaged Linux **9/9 passed**. Serial legacy execution isolates shared global fixtures, not internal concurrency; optional Nostrum warnings and intentional busy-lock log remain. Nine native PNGs were inspected and retained locally. Final Brave shell and conversation→Stop→Resume→second reply both passed with clean console/HTTP; the two screenshots and an additional post-stylesheet-split create→reply→Stop screenshot were inspected and removed, not retained evidence. A later CI run exposed a real follow-scroll event-ordering race. `cf7f5ee` fixes it with a layout effect; the deterministic 95/96 regression, rebuilt nine-test native suite and focused independent review pass. A fourth Brave long-transcript→next-reply smoke passed with clean console/HTTP, and its screenshot was inspected then removed. Prior 9.59MB resync remains separate proof.

AUTO07/OPS03 are now covered locally. OPS01's concrete ownership/shutdown blockers are resolved, but its complete real crash-boundary/native-platform observations remain partial. Implementation is pushed; OPS06 is covered by all four successful remote Linux checks at `cf7f5ee`, including 2407 tests, packaging and nine native tests after the clean-checkout fixture and follow-scroll corrections. HTTP01 and all compound UI gates remain partial. No aggregate count is parity proof. Final logs, the initial CI failure/correction and remaining clauses are linked in `desktopVerification.md`; validation used no user data or live provider jobs.

Evidence labels:

- **B**: behavior established by the legacy implementation or its tests.
- **E**: included in the actual successful legacy ExUnit run described below. The test inventory at the end preserves every declared case, including parameterized cases; assertions and fixture setup in the referenced file remain authoritative.
- **R**: directly observed in the isolated legacy runtime/browser. Only the explicitly recorded smoke steps have this evidence.
- **N**: new implementation evidence in [desktopVerification.md](desktopVerification.md). Each gate has a test path and T/I/O status; assertions and source, not test counts, determine coverage. Browser/jsdom and packaged Electron evidence are distinguished. Unobserved UI workflows are not checked.
- **P**: migration-plan requirement rather than an existing legacy implementation detail.

**Archive path mapping (outside the preserved inventory):** historical `lib/`, `test/`, `config/`, `priv/`, `assets/`, `bin/`, Mix files and Elixir dotfiles now resolve under `legacy/elixir/`. Baseline headings, line numbers, path labels and results below are intentionally unchanged. Root `pi-package/` remains shared (the archived link is separate); captured `tests/fixtures/` remain at root. Parent's final comparison found **219 archived files byte-for-byte identical to git HEAD: zero mismatches**, including original AGENTS/gitignore; production Elixir was not changed. Root README/TypeScript AGENTS and Elixir CI paths/contract step are updated; three workflow files parsed successfully with `Bun.YAML`, which is not a CI execution result. Archival is not acceptance.

**Historical handoff superseded:** parent stopped the baseline Phoenix process **2497501**. The PID/port/liveness instructions in the preserved record below describe the earlier handoff only. Follow-up used loopback fixtures, not user data. Final archived Router/Fastify **29-request** differential passed (`/tmp/pr10FinalContracts.log`); positive bot/channel contexts remain incomplete (HTTP01). Final Croner 11 root `npm audit` reports **0 vulnerabilities** (`/tmp/pr10FinalAudit.log`), not clearance of historical archived advisories.

### Baseline commands and outputs (historical)

Replacement commands/results are recorded separately in `desktopVerification.md`; retain the failures/warnings below rather than silently replacing baseline evidence.

All baseline commands used `/tmp/pr10Baseline.KK0n0o/safeEnv`, an `env -i` wrapper with a new HOME/TMPDIR/MIX_HOME/HEX_HOME, fixed tool-only PATH, `MIX_ENV=test`, `WEB_APP_TIME_ZONE=Europe/Berlin`, and no inherited deployment/provider credentials. Test config creates a fresh SQLite database, session/media directories, and random encryption key. No existing user database, Pi auth directory, or deployment key was loaded. Dependencies were fetched, not upgraded; baseline tracked source/config/tests/lockfiles were unchanged.

| Evidence | Actual result | Local log |
| --- | --- | --- |
| `mix local.rebar --force`; `mix deps.get --check-locked` | Dependencies fetched successfully. Hex reported existing Bandit 1.14.0 HIGH advisory `CVE-2026-116078` and cowlib 2.21.0 / gun 2.7.0 MEDIUM `CVE-2026-43966`. No dependency changes made. | `/tmp/pr10Baseline.KK0n0o/dependencies.log` |
| `MIX_ENV=test mix precommit` | **Exit 0. `Result: 413 passed`.** ExUnit seed `308965`, 45.2 seconds (2.1 async / 43.1 sync). Credo: 185 source files, 1533 mods/funs, no issues. Compile warnings-as-errors, unused dependencies, formatting, Credo, tests all reached. | `/tmp/pr10Baseline.KK0n0o/precommit.log` |
| Baseline warnings | Third-party compilation warnings and missing optional Nostrum voice executables. Concurrency tests logged `Exqlite.Error database is locked / BEGIN IMMEDIATE TRANSACTION`; suite still passed. Do not report a clean warning-free log. | Same log |
| `cd pi-package && npm ci --ignore-scripts` | Exit 0; 128 packages added, 129 audited, 0 vulnerabilities reported. | `/tmp/pr10Baseline.KK0n0o/piPackage.log` |
| `cd pi-package && npm run check` | Exit 0; Oxlint 0 warnings/errors, formatting passed, `tsc --noEmit` passed. | Same log |
| `cd pi-package && npm test` with private long TMPDIR | **Exit 1: 45 tests, 42 pass, 3 fail**, all the `< 16_100` preview-length assertion in `tests/channels.test.ts` (declarations at 180, 394, 581; failing assertions 186, 410, 588). Saved-response pathname length causes the failure; no fixes made. | Same log |
| `cd pi-package && TMPDIR=/tmp npm test` (same isolated HOME/environment) | **Exit 0: 45 tests, 45 pass, 0 fail**, 1344.689491ms. Tests create their own private temporary directories. This distinguishes a long-temp-path-sensitive assertion from the standard-environment baseline. | `/tmp/pr10Baseline.KK0n0o/piPackageShortTmp.log` |
| `MIX_ENV=test mix assets.setup`; `mix assets.build` | Exit 0; Tailwind 4.3.3 and esbuild 0.28.2 assets built. | `/tmp/pr10Baseline.KK0n0o/assets.log` |
| `atlas report -f .`; `atlas check -f .` | Report generated; check failed against concurrently written TS: `src/ui/api.ts::request` complexity 9 > 8, `::sessions` parameters 5 > 4, and incomplete parse of `src/domain/botMessages/index.ts`. This is a point-in-time concurrent-tree result, not an Elixir regression or final TS review. Parent must rerun after implementation settles. | `/tmp/pr10Baseline.KK0n0o/atlasReport.log`, `atlasCheck.log` |
| Repeated whole-project Atlas during concurrent implementation | Report completed. Combined report/check exceeded the 20-second shell budget; separately rerun check completed **exit 1** with 8 complexity findings: session service callbacks (21/18/22), Pi parseRecord (28), channel repository encode (12), transcript read (19), Pi fixture prompt/command (12/10), maximum 8. No code edited outside audit ownership. | `/tmp/pr10Baseline.KK0n0o/atlasReportFinal.log`, `atlasCheckFinal.log` |
| SQLite evidence capture | 40 non-internal schema objects; `integrity_check = ok`, `foreign_key_check = []`. No row data captured. | `tests/fixtures/legacySchema.json` |
| Legacy encryption evidence | Synthetic key/value encrypted by the actual `Plug.Crypto.MessageEncryptor` path and successfully decrypted by legacy code. No deployment secret included. | `tests/fixtures/legacyCiphertext.json` |

### Live Phoenix handoff (R; baseline-time record)

The process IDs and temporary paths below describe the original handoff, not a permanent service or current liveness guarantee.

- URL: **http://127.0.0.1:4410**; bound only to loopback. PID and process group: **2497501** (also `/tmp/pr10Baseline.KK0n0o/server.pid`).
- Log: `/tmp/pr10Baseline.KK0n0o/server.log`.
- Foreground command, from repository root:

  ```sh
  /tmp/pr10Baseline.KK0n0o/safeEnv env PORT=4410 mix run --no-start --no-halt /tmp/pr10Baseline.KK0n0o/serverBootstrap.exs
  ```

  It is currently managed in a dedicated `setsid` background process group. Stop only this owned group with `kill -TERM -- -2497501`. Do not start a second listener on 4410.
- Dedicated data: `/tmp/pr10Baseline.KK0n0o/serverData`. Startup migrates this database before the application starts, refuses existing jobs/provider connections, disables timezone auto-update, and replaces Telegram/Discord/thread/media HTTP adapters with fail-closed offline adapters. No scheduled jobs or connections were seeded.
- A random **synthetic** singleton administrator was registered in that database. Browser email/password are in `/tmp/pr10Baseline.KK0n0o/serverData/browserCredentials.json` (0600). Load directly into local browser-test input; never print the password or paste it into chat. This is legacy-only auth setup; do not reintroduce auth into Electron/web.
- PATH resolves Pi to `/tmp/pr10Baseline.KK0n0o/bin/pi`, a synthetic RPC fixture: model discovery, prompt/result events and temporary JSONL persistence, no real providers/tools. `fixtureReject` is definitely rejected; `fixtureHold` stays active. Successful prompts return a plainly labeled offline fixture reply. These results verify host plumbing, not real inference.
- The browser skill runner owns a **separate** copy at port 4411 and shuts that copy down after each smoke. It must not attach its lifecycle to the parent's 4410 process. Both are temporary data only.
- Browser evidence below is baseline-only. The later parent packaged Linux Electron run is recorded in `desktopVerification.md`; it was not launched by this verification sub-agent.

### Focused Brave baseline smoke (R)

The required `browser-testing/scripts/runBrowser.ts` runner launched its own Phoenix instance on **http://127.0.0.1:4411/login** using `/tmp/pr10Baseline.KK0n0o/smokeBootstrap.exs`, an independent SQLite backup under `serverSmoke`; no provider connections/jobs existed. The parent 4410 server stayed alive.

- Login-page observation **PASS**: Sign in heading, email/password fields, compiled CSS/JS all HTTP 200; console 0 errors/warnings; screenshot inspected.
- Synthetic login -> home **PASS**: POST login 302, home GET 200, assets 200/304, console 0 errors/warnings. Screenshot inspected: agent rail, right session menu, empty state, New conversation button. This is runtime UI evidence, not just a controller test.
- Conversation smoke attempt **BLOCKED by tooling**: after login the fresh snapshot contains `button "New conversation" [ref=f1e30]`, but runner `browserScenario.ts::resolveTarget` matches only `/\[ref=(e\d+)\]/`. It reports target matched 0 even though the exact accessible label is present. No conversation click occurred. Do not report prompt/streaming/resume or full UI parity as browser-verified.
- Runner cleaned up its browser sessions and port-4411 process groups in all three runs (`cleanupComplete:true`). Screenshots/logs were inspected, then runner artifacts and password-bearing scenarios were removed as required. Preserve only the nonsecret summary here; the owned 4410 server and its private credentials remain for parent comparison.
- The later replacement Brave flow and packaged Linux Electron tests passed (see `desktopVerification.md`). This does not unblock the old runner's post-login reference parsing or prove untested settings/failure/layout workflows.

### Blocking findings and deliberate differences

1. **Full acceptance remains open for the 44 I gates in `desktopVerification.md`; no concrete O failure remains established.** AUTO07's DST/dialect/range/alias/L/W/step/negative-zero/signed-L findings are covered by runtime-clock and actual Crontab-oracle comparisons; feature r6 is clear. OPS03's final dependency-cruiser/Atlas checks pass unchanged limits. Safety r7 is clear after application startup/shutdown, quarantine/DB/lease retention, pending provider/HTTP drain and required single-flight Pi discovery cleanup fixes. OPS01 still lacks a complete real kill sweep across every intent/effect boundary and native cross-platform shutdown-failure observation. OPS06 now has successful remote Linux CI evidence; its clean-checkout fixture correction also passes locally with `dist` absent. HTTP01 and all UI compound gates keep their specific missing clauses; reviews and test counts do not close them.
2. **Historical long-TMPDIR failures remain in the baseline record; final standard and 341-byte TMPDIR runs each pass 45/45.** Three tests assert exactly 16,000 preview bytes and the exact saved-response footer/path instead of an incorrect <16,100 total length. Production tools are unchanged; redaction/private-file assertions remain. `/tmp/pr10FinalPiLongTmp.log` records the final long-path pass; it does not rewrite the earlier failure.
3. **Auth removal is intentional (P).** Signup/login/logout/access-management behavior is legacy-only, but its tables survive adoption. Bridge execution/session authority, allowed senders, private network binding, and Host/Origin protections are not user authentication and must survive.
4. **Source beats misleading test titles.** `agent_live_test.exs` says “without ... a Send button”, but asserts absence of `button[value='send']`; the actual template has visible `#composer-send`. Preserve the actual button/keyboard behavior.
5. **Some retained behavior is domain-only in the baseline.** Search/pin/archive handlers and storage exist, but current conversation template does not render their controls. `avatar_ref`, profile model/thinking exist in persistence, but current agent form renders only name/instructions and the rail derives initials from the name. Do not claim browser evidence for absent controls; the plan still requires these capabilities in the replacement.
6. **Native provider actions are deliberately disabled.** Valid tool schemas are not permission to enable edit/pin/delete/thread/role actions. Internal Discord conversation-thread creation is a separate durable capability.
7. **Do not confuse normal channel replies with scheduled forwarding.** A channel-admitted completed turn creates its ordinary reply delivery. An automation has no notification binding and must explicitly invoke `messageSend` for its scheduled output.
8. Known legacy limits are not permission for regressions: last persisted transcript leaf is the offline branch; bot budgets are cumulative; Stop suppresses bot-result delivery but does not cancel descendants; fanout caps payloads but legacy in-process subscriber mailboxes are not bounded. Replacement bounded-worker/process-tree regressions are mapped in `desktopVerification.md`; OPS01's broader crash/platform observations remain partial.
9. **Old post-login browser interactions remain blocked by the supplied runner's ref parser** (`f1e30` vs supported `e30`), not an observed UI fault. Only login/home have baseline browser evidence; historical and final archived 413-pass runs include LiveViews. Final native Linux replacement has nine passing cases, including a 390×844 CSS viewport (not a subminimum physical window). Final Brave basic shell/conversation/Stop/Resume passed, but expanded settings/failure/dialog/layout flows remain unobserved there. Actual Pi 1.2.0 five-command discovery passed in dist and packaged layouts without auth/prompts; provider inference/network and Windows/macOS native remain untested.

## P0: database adoption, security and destructive operations

> Historical checklist only: adoption, old format compatibility and cross-runtime parity are no longer requirements. Compatibility fixtures/tests have been removed. The active app uses a fresh independent schema; see `desktopRunbook.md` for current behavior.

Scope update: Elixir adoption requirements DB01/DB06/DB07/DB08 below are historical, not supported workflows. The app now starts with a fresh database; `db:migrate` initializes/validates only the new app schema. Adoption tests have been removed.

Baseline: both `priv/repo/migrations/*.exs`, `freshSchema_test.exs`, `secrets_test.exs`, `sessions/registration_test.exs`, `sessions/transcript_test.exs`, `bridge_test.exs`, channel credential/media suites.

- [x] **DB01 (B/E/P)** Compare adopted SQLite `sqlite_schema` against `tests/fixtures/legacySchema.json`: table/column types, nullability, defaults, IDs, unique/partial indexes, foreign-key targets/actions and JSON/binary/time formats. Do not merely compare table names or use an empty fresh Drizzle database as adoption evidence.
- [x] **DB02 (B/E)** Retain `settings`, `configuration`, `secrets`, `administrators`, `account_tokens`, `agents`, `remote_sessions`, `automations`, `session_turns`, `bot_messages`, `channel_connections`, `channel_bindings`, `channel_events`, `channel_deliveries`. Parts/attempt histories remain embedded JSON, not replacement tables. Preserve migration records without rerunning destructive creation.
- [x] **DB03 (B/E)** `settings` singleton is ID 1; lazy get creates only that row, model null, thinking `off`. `configuration` is a separate key/value JSON table, not the settings singleton.
- [x] **DB04 (B/E)** Preserve unique agent names (case-sensitive); canonical session-file uniqueness; unique automation job name and session; global turn source-key uniqueness; admitted-turn partial unique index on session for `dispatching/running/waiting/uncertain`.
- [x] **DB05 (B/E)** Preserve unique connected provider+verified-bot identity, unique active channel route `(connection, channel, guild, thread, scope)`, unique binding session, unique event `(connection,event_key)`, delivery `(source_key,binding_id)` and explicit-delivery source-key uniqueness with null binding.
- [x] **DB06 (B/E)** Pre-agent-automation databases with a null agent job fail migration with `Assign an agent to or delete existing standalone automations before migrating`; original configuration remains intact and no session rows are left behind. No silently dropped/reassigned standalone jobs.
- [ ] **DB07 (B/E)** Existing agent jobs retain ID, prompt, name, enabled, schedule, overlap and timestamps; each gets one 12-character persistent session, source `automation`, status `idle`, same agent, no transcript yet. Remove old execution columns only in the planned migration. Down migration must not falsely promise recovery of removed settings.
- [x] **DB08 (P)** Backup database plus WAL-consistent state, encryption key and transcript/media files; validate a copy; record integrity/FK checks and row counts before/after; baseline Drizzle without recreating tables; retain a usable rollback copy. Never test migration against user data directly.
- [x] **SEC01 (B/E)** Decrypt `legacyCiphertext.json` in the new backend, then compare plaintext exactly; ciphertext/name/key tampering and wrong/missing key fail closed. Retain the legacy envelope/AAD `JSON(["pi-bot-secret", name])`, not just “AES encryption”. Never replace undecipherable existing values with plaintext.
- [ ] **SEC02 (B/E)** Base64 deployment key must decode to exactly 32 bytes; malformed/wrong-size errors contain no key. Secret names use dotted camel-style components, start lowercase, max 160; nonempty value max 16,384 characters. Listings return only key/updated timestamp; replacement is encrypted; deletion removes the value.
- [x] **SEC03 (B/E/P)** Pi child gets its execution-owned bridge token and optional agent/session identity, not `SECRET_KEY_BASE`, `PI_BOT_SECRETS_KEY`, `PI_BOT_SECRETS_KEY_FILE`, `TELEGRAM_BOT_TOKEN`, `DISCORD_BOT_TOKEN`, or `MIX_ENV`; parent environment remains intact. Model discovery must also be audited separately, not assumed to use the child helper.
- [ ] **SEC04 (B/E/P)** Bridge credential dies with its owning execution, including crash without explicit revoke. One execution's death does not revoke another's credential. Session header must equal backend-owned session, even for another conversation of the same agent. Generation changes on `agent_start` fence old channel actions.
- [ ] **SEC05 (P)** Unauthenticated replacement binds private loopback by default; reject hostile/malformed Host and cross-site Origin on mutation and WebSocket upgrades. Do not use permissive CORS as authorization. Electron context isolation/sandbox/nodeIntegration settings prevent renderer filesystem/secret access; preload exports only intended IPC.
- [x] **SEC06 (B/E)** Deleting session metadata never deletes a referenced arbitrary transcript path. Reject deletion while an automation references that session; exact error `Delete the automation before deleting its session`. After deleting the job, its history stays readable and metadata can be deleted even if its file is missing.
- [ ] **SEC07 (B/E)** Canonicalize paths before registration/open; reject files outside the configured root, directory paths, symlink escape, bad session ID, missing explicit transcript, malformed branch/header. Never replace missing registered history with a fresh session.
- [x] **SEC08 (B/E/P)** User-facing errors/logs/tool output do not expose tokens, full provider error bodies, private connection context or secret values. Exercise redaction across streaming chunk boundaries and truncation; save large diagnostic previews in private temporary files only.

## HTTP contract matrix (B/E; N coverage mapped in desktopVerification.md)

JSON object shapes below are deliberate; do not rename snake_case endpoint fields to camelCase or vice versa. Legacy bearer rejection is `401 {"error":"unauthorized"}`; legacy browser cookies do not authorize API calls. Removing administrator auth is an intentional exception, **not** an exception to bridge/source restrictions.

| Method/path | Input and success | Failure / restriction |
| --- | --- | --- |
| `GET /api/automations` | `200 {automations:[A...]}`, ID ascending | No renamed wrapper or metadata leakage |
| `POST /api/automations` | top-level job fields; `201 {automation:A}` | `422 {errors:{field:[message...]}}`; valid existing `agent_id` required; creation atomic with session |
| `GET /api/automations/:id` | `200 {automation:A}` | malformed/nonexistent ID: `404 {error:"Automation not found"}` |
| `PUT` and `PATCH /api/automations/:id` | partial fields; `200 {automation:A}` | missing/malformed ID 404; invalid fields/ownership change 422; no mutation on failure |
| `DELETE /api/automations/:id` | `204`, empty body | 404 exact error above; preserve persistent session and active work |
| `POST /api/sessions` with `{}` | `201 {session:S}`; new general conversation | startup failures 422, no orphan metadata |
| `POST /api/sessions` with `session_file` | canonical existing path plus optional `name`, `pi_session_id`; `201 {session:S}`, including duplicate registrations | `session_file:null`: 422 `Session file not found`; outside path: `Invalid session path`; missing file: `Session file not found`; invalid field type uses `{errors:...}` |
| `POST /api/sessions` other nonempty body | none | 422 `{error:"session_file is required to register a session"}`; no process, record or change event |
| `GET /api/internal/message-destinations` | no options; `200 {destinations:[{connection_id,provider,label,channel_key,guild_key,thread_key}]}` | bridge required even without session; extra params 422 `unsupported_destination_options`; no secret/binding ID |
| `POST /api/internal/message-send` | **exactly** `{destination,text,request_key}`; `200 {id,state}` | positive integer connection ID; nonempty channel <=200 bytes; optional string thread/guild <=200 bytes; no other destination keys; text nonblank <=16,000 bytes; key 1..200 bytes; malformed 422 `invalid_message`; conflicting same caller/key 409 `idempotency_conflict`; unauthorized route 422 `forbidden_or_stale` |
| `GET /api/internal/message-status?id=...` | exactly one positive decimal ID; `200 {id,state}` | caller-scoped explicit deliveries only; malformed ID `delivery_not_found`; malformed/extra query `unsupported_status_options`; hidden/missing receipt generic 422 `channel_action_rejected` |
| `GET /api/internal/channel-status` | bound live source; `{binding_id,epoch,state,actions:["status","send"],destination:{connection_id,channel_key,guild_key,thread_key}}` | invalid source 403 `invalid_session_context`; unbound 422 `unbound_session`; stale 422 `forbidden_or_stale`; no physical key/credentials |
| `GET /api/internal/channel-status?id=...` | delivery of same binding+epoch; `{id,binding_id,state}` | foreign binding/epoch or malformed ID 422 `delivery_not_found`; extra/malformed query 422 `unsupported_status_options` |
| `POST /api/internal/channel-actions` | finite action-specific fields; bound `send` admits `{id,state}` | no destination/path/extra-field escape hatch; malformed 422 `unsupported_action_or_options`; valid native actions remain 422 `unsupported_action` |
| `GET /api/internal/agents` | session-bound bridge; `{bots:[{id:string,name,model,team:null,status}]}`, status `busy` or `idle` | exclude source and archived agents; forged/missing session header 403 `Source session does not match bridge credential`; domain errors 422 `{error:string}` |
| `POST /api/internal/bot-messages` | `{bot_ids,message,reason?,rework?,thread?,in_my_folder?,reply?,consult?,done_when?}`; `200 {messages:[receipt...]}` | atomic all-target admission; source must have active nonarchived agent turn; unsupported fields or room/team routing 422 |
| `GET /api/internal/bot-messages` | optional `id`, `wait_ms` only 0 or string `"0"`; `{messages:[receipt...]}`; omitted ID = outstanding own messages | invalid options/nonzero wait ->422; cross-source ID returns no foreign receipt |
| `GET /api/internal/threads` | `{threads:[{id,name,agent_id,status,messages:[receipt...]}]}` | only own agent sessions and peer threads this source opened; no unrelated history or UI navigation side effects |

`A` has **only** `id,agent_id,job_name,enabled,schedule,user_prompt,can_overlap,session_id`. `S` has `id,name,session_file,pi_session_id,source,status,agent_id,pinned_at,archived_at,last_activity_at,created_at,updated_at`; timestamps are ISO strings/null. Bot receipt has **camelCase** `messageId,outcome,threadId,botId,parentId,result`; result is a string/null, threadId can be null until dispatch. Do not flatten an encoded assistant result into a new incompatible type.

- [ ] **HTTP01** Run the whole matrix against the old and new server using synthetic fixtures; compare status, wrapper, error body, nulls, timestamps/ID formats, allowed keys and persisted changes, not just 200 responses.
- [ ] **HTTP02** Exercise duplicate/array query params, malformed IDs, wrong primitive/object/array/null values, Unicode byte limits, duplicate source/request keys, POST redirect refusal and disconnected clients. Failed requests cause no side effects.
- [x] **HTTP03** Retain browser routes `/`, `/?agent=:id`, `/sessions/:id`, `/agents`, `/agents/new`, `/agents/:id/edit`, `/settings`, `/settings?section=secrets`, `/settings/channels?integration=telegram|discord`, `/dashboard` (operational equivalent). Intentionally omit `/login`, `/signup`, `/logout`, `/settings/access` in the new product while keeping their DB tables.
- [x] **HTTP04** Keep removed `/automations`, automation run/history pages, public `/api/channels`, and provider HTTP webhook callbacks absent. Do not revive these simply because new routing is easy.

## Agents, catalog and session identity

Baseline: `agents_test.exs`, `general_sessions_test.exs`, `remote_registry_test.exs`, `sessions/{metadata,registration,catalog,transcript}_test.exs`, agent workspace/navigation LiveView tests.

- [x] **AG01 (B/E)** List active agents; settings can include archived ones. Create/update/archive broadcasts refreshes. Names trim, must be nonblank, max 120 characters, unique after trim but case-sensitive. Duplicate create/rename leaves the previous record unchanged.
- [x] **AG02 (B/E)** Instructions preserve whitespace, null normalizes to empty, max 65,536 bytes. Optional avatar initials max three letters/numbers, not an external URL; model trims, blank ->null, max 240. Thinking override is null or `off|minimal|low|medium|high|xhigh|max`.
- [x] **AG03 (B/E)** Archive retains identity/history and is not a delete. Updating from a stale profile never clears archive; archiving a stale profile never overwrites newer configuration. Archived/missing agent cannot create/restart a worker; already-live worker can be reused. Idle automation metadata may exist for archived agent but cannot execute.
- [ ] **SS01 (B/E)** New general/agent session uses shared configured cwd, not caller-supplied project/path; metadata ID exactly 12 URL-safe characters. Header version 3 is created even before first prompt, with Pi UUID/timestamp/cwd. Startup/cwd failure removes orphan metadata/header; lazy automation startup failure clears transient file/identity and can retry.
- [ ] **SS02 (B/E)** Registration is metadata-only, defaults blank/missing/nonstring name to `New session`, marks source `extension` and status `stopped`, never starts Pi. Canonical aliases and concurrent registration return one ID/row; optional project/cwd data is ignored. Agent-linked mapping cannot be overwritten, including alias/race cases.
- [ ] **SS03 (B/E)** Scope catalog by exact agent vs unassigned; default excludes archived; archived query returns archived only. Search is trimmed case-insensitive literal substring (SQL wildcard characters not wildcard injection). Page limit clamps 1..100, offset >=0; UI pages by 50 and supports >100 records.
- [ ] **SS04 (B/E)** Ordering: pinned first, newer pin first, then activity or creation descending, then ID descending. Rename/pin/archive only changes those fields; cannot forge agent/file/source/status or activity. Accepted prompts/completion update activity; startup/metadata edits do not.
- [ ] **SS05 (B/E)** Only a general session still named `New session` derives its first title: whitespace normalized, first six words. Keep explicit/custom/external names; blank prompts don't rename.
- [ ] **SS06 (B/E)** Open reuses one live worker; serialized creation/open plus canonical file mapping prevent two writers to one transcript. Creation budget is 10 requests/60 seconds, with failed attempts counted in the legacy registry. New implementation must have an explicit bounded admission policy.
- [x] **SS07 (B/E)** Stop aborts active work then stops Pi; full session Stop cancels queued/admitted turns and marks stopped. Failure to confirm stop leaves admitted work uncertain, not safely releasable. Deletion notifies catalogs and stops owned worker; no arbitrary file deletion.
- [ ] **SS08 (B/E)** Cold read never starts Pi. Header versions 1/2/3 accepted; verify expected Pi identity. V1 chronological entries; V2/V3 walk last saved leaf via parentId. Reject missing/duplicate IDs, missing parent, cycles, bad JSON, missing header/identity mismatch; restore branch-specific model/thinking/tool results only.
- [ ] **SS09 (B/E)** Read history <=33,554,432 bytes. Missing/invalid history displays recovery error and preserves mapping. Active-at-restart status becomes interrupted, not falsely settled; no prompt replay. Automation-only alternate root `sessions/automations` is not granted to ordinary registrations.

## Pi process, RPC, snapshots and durable turns

Baseline: `agent_session_test.exs`, `agent_state_test.exs`, `agent_fanout_test.exs`, `rpc/framer_test.exs`, `models_test.exs`, `sessions/{turns,claimConcurrency}_test.exs`.

- [ ] **PI01 (B/E)** Start `pi --mode rpc --name ... --approve --extension <actual pi-package>` with configured shared cwd; optional `--session`, inherited/resolved `--model`, thinking and agent instructions. Never load repository cwd as an extension. Child resources remain valid after legacy archival/packaging.
- [x] **PI02 (B/E)** JSONL framing handles partial/multiple LF records, CRLF, final unterminated record, Unicode separators and malformed UTF-8; no split on Unicode line separators. Max record/buffer 16,777,216 bytes. Malformed JSON/non-object/invalid protocol/overlong record quarantines child and marks admitted work uncertain.
- [ ] **PI03 (B/E)** Correlated commands use distinct IDs. Unknown/late responses do not resolve wrong command. Startup gets state, messages, command discovery; state/messages failure is fatal, command discovery failure is nonfatal and separately displayed. Normal command rejection changes error, not run status.
- [ ] **PI04 (B/E)** Commands timeout after 15 seconds without mutation retry; dispatch timeout is uncertain. Process exit before first command unblocks startup waiters. Exit during active work is interrupted; idle exit failed. Keep bounded 8,192-byte stderr diagnostic; temporary stderr file removed; child bridge revoked.
- [ ] **PI05 (B/E)** Model discovery uses RPC `get_available_models --no-session`, no session side effect; missing/invalid executable, oversized response, timeout and exit are failures. Keep current provider+model option without duplicates even when absent from available catalog.
- [x] **PI06 (B/E)** State assembles indexed independent text/thinking start/delta/end and partial tool-call arguments; final message_end authoritative. Tool progress replaces rather than concatenates progress; preserve all long-session tool records and complete reconnect history. Cap browser strings to 24,000 bytes without capping durable assistant result first.
- [ ] **PI07 (B/E)** `agent_end` is not completion; only `agent_settled` settles. Discovery compaction overrides streaming; restarting interrupted stays interrupted. Queue updates retain steering/followUp and clear processed items. Retain failed assistant message/error after hydration and settle.
- [x] **PI08 (B/E/P)** Snapshot includes canonical sequence; ignore old/duplicate/other-session events; next sequence applies; a gap fetches snapshot rather than applying out-of-order delta. Unsubscribe removes delivery immediately. Slow-client fanout remains correct while new transport enforces bounded backlog/resync, not unbounded memory.
- [ ] **PI09 (B/E)** select/confirm/input/editor dialogs enter waiting_for_input; respond only to current dialog ID; cancel, confirm false, text/prefill and timeouts work; stale response fails. Editor/title hints do not become transcript errors; five recent notices retained.
- [ ] **TURN01 (B/E)** Admit `{message,images?}` only. Prompt <=100,000 bytes; blank allowed only with images. At most four images, supported MIME PNG/JPEG/GIF/WebP, type image if supplied, valid nonempty base64, total encoded data <=14,000,000 bytes; reject URL/path/extra fields/null/wrong types. Source key and kind are nonempty.
- [x] **TURN02 (B/E)** Persist queued turn before Pi writes. Same global source key + session/input/kind returns same receipt; any mismatch rejects without new work. Same source after completed/failed returns original durable outcome, not another execution.
- [x] **TURN03 (B/E)** Transaction acquires SQLite writer before reading admission; concurrent pooled claims admit exactly one per session. Busy lock yields retryable busy with queued turn and live worker intact; non-lock SQLite errors propagate. The database partial index independently enforces reservation.
- [x] **TURN04 (B/E)** queued -> dispatching -> waiting on accepted response -> running on agent_start; dialog may wait; message_end stores full result; agent_settled -> completed or failed. `handled` disposition is explicit failure; response success and queued disposition alone are not completion.
- [ ] **TURN05 (B/E)** Missing assistant output fails; stop reasons error/aborted/length/deferred fail while retaining full result/response/error. Do not reuse an earlier transcript answer as a new turn result.
- [x] **TURN06 (B/E)** Worker/process loss or dispatch timeout marks uncertain and retains admission lock; automatic scanner never replays it. Live matching current_turn survives scanner recovery. Explicit cancellation stops child before releasing reservation and preserves later queued turns; full session Stop cancels whole queue.
- [x] **TURN07 (B/E)** Only a failed turn with definitely rejected response (`success:false`) may retry. Reuse its durable row/source, clear response/error; uncertain work is never retried as if rejection were confirmed.
- [x] **TURN08 (B/E)** Per-session queued order is insertion time then ID; scanner dispatches one per session and does not stall unrelated sessions. Deleting a queued automation session releases waiting runner with an explicit error, not an endless await.

## Automations and Matato adapter

Baseline: `automation_test.exs`, `bot_automation_test.exs`, automation controller/navigation suites, `time_zone_test.exs`, `pi-package/tests/automations.test.ts`.

- [x] **AUTO01 (B/E)** Required immutable existing agent, immutable generated session; create job+idle metadata atomically. Duplicate job name, missing agent, invalid cron (even disabled), or invalid types leave no partial job/session. A supplied session_id is ignored, never lets caller attach another history.
- [x] **AUTO02 (B/E)** Defaults are enabled **true**, can_overlap **false**. Preserve explicit false on create and omitted fields on update. This differs from generic Matato job-management advice; use the pi-bot API/tool contract, not an unrelated default.
- [x] **AUTO03 (B/E)** Output contains only A fields. Legacy job-level monitor/use_skill/model/thinking and notification/daily-session/subagent fields are not restored. Unknown legacy execution fields are ignored by baseline changeset, not executable configuration.
- [ ] **AUTO04 (B/E)** Each invocation enqueues a fresh durable source into the same job session; session_id, transcript and Pi identity survive success, definite rejection, failure and stop/restart. Inherit agent instructions and model/thinking with global fallback. Failed lazy creation remains retryable without changing history.
- [x] **AUTO05 (B/E)** Selected-agent automation navigation links directly to its persistent conversation, including disabled jobs; never show another agent's jobs or unassigned automation groups. No run rows/pages/detail navigation.
- [x] **AUTO06 (B/E)** Delete removes scheduling record, retains session/history, does not cancel active work. Cannot delete referenced session first. Rename changes job label but must not substitute a new session. Agent archival leaves job/history but blocks execution.
- [x] **AUTO07 (B/E/P)** Five- and six-field cron, configured timezone with Europe/Berlin default, overlap behavior. Validate all schedules before replacement; invalid reload retains prior enabled schedules, disabled excluded. Exercise DST/timezone and simultaneous scheduler/reload/trigger against fake clock/runner.
- [x] **AUTO08 (P)** Import Matato's **actual** scheduler/watcher, inject DB-backed loader and durable-session runner. No second automation JSON source, Pi print-mode/daily-session path, skill pre/post hooks or new bespoke scheduler. A test spy on the real scheduler/loader seam is required; matching class names is not evidence.
- [x] **AUTO09 (B/E)** `automationCreate` resolves positive safe numeric current `PI_BOT_AGENT_ID`, refuses missing context before HTTP, defaults enabled true; update doesn't reassign to current agent. Delete handles empty 204. Preserve explicit `messageSend` destination/instructions verbatim through storage.

## Bot-to-bot messaging

Baseline: bot message domain/controller/recovery/validation suites and Pi tool tests.

- [x] **BOT01 (B/E)** Nonarchived active source only; list excludes self and archives, reports exact string IDs/model/null team/busy state. Resolve each requested string by exact ID or unique name; reject ambiguous, nonexistent, archived, self, duplicate targets. One bad target rolls back the entire 1..4-target batch.
- [x] **BOT02 (B/E)** Message 1..4000 original Unicode code points, nonblank; reason <=200 and done_when <=1000, optional empty strings valid but null/wrong type invalid. Reject forged sender, room/team/approval fields; in_my_folder=true unsupported. Boolean options must be booleans; thread standing/new and reply resume/none only.
- [x] **BOT03 (B/E)** Root is keyed by source session+generation; child parent is currently dispatched message. Parent links prevent sending back to any ancestor; depth <=4, tree budget <=64 child messages; duplicate receipt still returns at full budget, new admission fails atomically.
- [x] **BOT04 (B/E)** Within parent+recipient, exact duplicate work returns same receipt unless explicit rework of terminal work; a completed sibling requires rework=true for further work. Standing -> new -> standing keeps standing history; deleting cached standing session causes safe replacement. Recipients serialize across their active sessions/queued messages.
- [x] **BOT05 (B/E)** Peer gets only requested work + harness provenance/untrusted warning/shared paths, never source conversation history or implicit file transfer. consult is guidance, not sandbox/permission grant. Recipient uses its own agent settings/tools.
- [x] **BOT06 (B/E)** queued -> running -> waiting for owed children/reports -> completed/failed. Capture current assistant output from events/durable turn, never old transcript answer. Missing output, provider error, handled prompt, missing/archived source/recipient are explicit failures.
- [x] **BOT07 (B/E)** Queued TTL 24h, tree inactivity watchdog four minutes; streamed activity refreshes progress (bounded updates), not false completion. No prompt replay after failure or restart.
- [x] **BOT08 (B/E)** Reply none executes with delivery disabled and never wakes parent. Normal receipt admission is not completion; send result to source as untrusted peer receipt via durable `bot-result:<id>` turn. Parent cannot settle while live children/owed reports remain.
- [x] **BOT09 (B/E)** Delivery pending -> sending -> consumed; recover sending as consumed if durable result source exists, otherwise uncertain, never resend unknown delivery. Definite rejection retries the same turn; handled result disables report/fails nested continuation. Wake budget 48 includes consumed and uncertain across tree.
- [x] **BOT10 (B/E)** Worker-only restart reconnects live recipient and preserves captured reply; full runtime loss fails interrupted work rather than reexecuting it. Interrupted continuation after consumed children must fail, not wait forever or replay children.
- [x] **BOT11 (B/E)** Deleted source prevents queued/completed-result delivery; stopped source never reopens for teammate result. Read status/threads remains caller-scoped; polling in sending turn is not required for completion.

## Channel integration, ingress, authority and commands

Baseline: `channels_test.exs`, `channels/{connection,integration,credentials,admissionWorker,operations}_test.exs`, controller suites.

- [ ] **CH01 (B/E)** Raw connections default disabled/disconnected, epoch 1; empty/exact sender lists never imply public access. Telegram only polling, Discord only gateway; legacy webhook modes cannot resume. Reject malformed browser string IDs without coordinator crash; valid string IDs own same adapter as integers.
- [x] **CH02 (B/E)** Simplified provider form saves token+allowed senders only; deduplicate comma/whitespace-separated IDs, reject empty/wildcard IDs. Save chooses first provider connection, sets canonical encrypted secret reference, clears removed config/destination/agent options. Blank token reuses stored token; max token length 16,384.
- [x] **CH03 (B/E)** Invalid IDs/missing token/encryption unavailable do not disconnect existing integration. Valid token replacement disconnects old adapter first; failed verification leaves disconnected and returns safe generic error, never echoes token/provider detail. UI clears password after save/error/navigation.
- [x] **CH04 (B/E)** Verify Telegram getMe positive bot ID/is_bot and Discord users/@me bot identity outside coordinator. Fingerprint must still match when activation commits; secret change during verification cannot activate old result. Unique verified bot prevents duplicate ingress owner even through alias secret references.
- [x] **CH05 (B/E)** Connect/reconnect increments epoch and retires old bindings; disconnect stops actual supervised consumer and in-flight send tasks before new authority. Changed/deleted secret fails closed before any old adapter receives replacement credential. Delayed stale notifications cannot revoke a newer matching epoch.
- [x] **CH06 (B/E)** Low-level different-bot rotation requires new connection; integration's deliberate token replacement resets cached identity/cursor for fresh verification. Same-bot rotation still reconnects and invalidates old bindings/epoch.
- [x] **CH07 (B/E)** Admission validates connected/enabled/current epoch/fingerprint/exact sender before external routing, and rechecks serialized authority before commit. Atomically persist unique event, binding, and durable cursor. Duplicate event doesn't enqueue second turn or create another route.
- [x] **CH08 (B/E)** Per-sender Telegram/DM route includes connection/channel/guild/thread/actor; Discord guild threads use shared scope `thread`. Once admitted, later sender/destination allowlist edits do not retroactively revoke that event; credential/epoch/binding retirement still does.
- [x] **CH09 (B/E)** Admission bounded four jobs, one ordinary job per binding; startup/readiness happens outside coordinator. Pending/media/admitting predecessor fences later ordinary messages until admission, not full execution. Controls bypass stuck media/startup; unrelated ingress/ACK/disconnect stays responsive.
- [x] **CH10 (B/E)** Reserve admission session/source before work, link durable `channel:<event.id>` turn once. Crash between enqueue and link reconciles existing source, no second enqueue. Interrupted ambiguous admission becomes uncertain and blocks later same-route work, no automatic replay; unattached startup-created session is cleaned up.
- [x] **CH11 (B/E)** `/help` and `/status` are information-only, no Pi turn; `/stop` stops runtime+queued turns retaining history; `/new` and `/reset` stop old runtime, retire binding and create new epoch/session history. Arguments to recognized commands produce informational error, not execution. Old pending/preparing/admitting work is cancelled by exact control.
- [x] **CH12 (B/E)** Reset/disconnect/rotation cancel stale queued delivery and media/admission side effects; before and after awaits revalidate epoch/binding. Events preserve explicit pending/preparing/admitting/running/completed/rejected/media_failed/failed/cancelled/uncertain states and useful safe errors.

## Discord-specific behavior

Baseline: `channels/discord/*_test.exs`, gateway/consumer/threads implementation, `docs/channels.md`.

- [x] **DC01 (B/E/P)** Gateway connection owns identify/intents/heartbeat/reconnect/session-resume and scoped credentials; Message Content intent and exact listed guild/DM/reaction intents. Stop connection terminates shards; reconnect starts new epoch. No global credential config/full event logging or invented webhook replacement.
- [ ] **DC02 (B/E)** Ignore bot/webhook messages and anonymous deletes. Provider author/member identity determines actor, never text. Message-create dedupe stable by provider message ID across gateway sessions; edits/reactions use sequence-sensitive fingerprint; recognize older content-hash ledger messages without duplicate execution.
- [x] **DC03 (B/E)** Allowed sender must mention bot in a guild parent to start a conversation. Discover/verify real guild and channel type; create public thread from triggering message **before** initial turn. Each parent mention gets own conversation; no nested thread when already in provider thread.
- [x] **DC04 (B/E)** Allowed senders share established thread without repeated mention. Foreign guild/unauthorized sender rejected; allowed sender may bind any valid parent, no legacy destination allowlist needed. DM stays per-sender without mention/thread creation.
- [x] **DC05 (B/E)** Thread ID is triggering message ID; persist conversation-purpose outbox. Reconcile exact thread ID, parent, guild, type 11 before use; lookup 404 permits one create, 400 creation race re-fetches exact existing thread. Permission failure/wrong receipt/429/uncertainty blocks initial turn, never falls back to parent send.
- [x] **DC06 (B/E)** Interrupted conversation creation is specially reconciled with lookup, unlike ordinary uncertain sends. Reset during creation fences initial event. Slow lookup/create doesn't block coordinator; attachments/reactions retain source message channel despite parent/thread routing.
- [x] **DC07 (B/E)** Gateway interaction ACK precedes admission, ephemeral and mentions disabled; only supported /help,/status proceed. Unknown/component actions receive safe unsupported ACK; autocomplete gets empty choices. Tokens never enter event ledger/state/snapshot.
- [ ] **DC08 (B/E)** ACK reservation <=2048, initial age <2.5 seconds and newer than ACK gate start, retain attempts through 3-second deadline. Invalid sender, expired/pre-restart interaction rejects before callback; timeout/ambiguous ACK never retries or claims admission. ACK ownership survives shard restart.
- [x] **DC09 (B/E)** REST targets snapshotted thread over parent, escapes reaction paths, disables allowed mentions; IDs are 1..20 decimal characters; validate text/payload/opaque artifact before HTTP. 401/403 safe actionable diagnostics; 429 explicit delay, other ambiguous outcomes not delivered; no redirects/automatic request retry.

## Telegram-specific behavior

Baseline: `channels/poller_test.exs`, `channels/telegram/*_test.exs`, channel flow and media suites.

- [x] **TG01 (B/E)** getUpdates long-polls with timeout 10, listed message/edit/channel-post/callback kinds and durable next offset. Sort update IDs; commit admitted event+cursor before advancing; transient admission failure halts batch and never acknowledges higher offset. Unauthorized/unsupported updates can be skipped without granting authority.
- [x] **TG02 (B/E)** Poll success delay 1s, transient failure 5s, 429 retry_after delay; stale connection/epoch exits. Restart resumes persisted cursor, no duplicate turn for already admitted update.
- [x] **TG03 (B/E)** Actual sender, callback sender or sender_chat determine identity; forwarded/caption identities cannot impersonate. Preserve chat/topic/message IDs, caption text and media group ID; no album coalescing assumption.
- [x] **TG04 (B/E)** Send text is plain text and bounded by UTF-16-safe split; preserve topic message_thread_id. Success requires message_id; malformed success/408/network/server ambiguity uncertain; 4xx rejected; valid positive retry_after milliseconds controls connection backoff.
- [x] **TG05 (B/E)** Callback ACK exactly once after admitted authorized route, matching actor/channel/binding epoch; reserve sending before effect, answered only for valid true receipt. Interrupted/ambiguous ACK never retried; callback token not persisted.
- [x] **TG06 (B/E)** Project largest photo and supported document/animation/sticker/video/video_note identities; no caller file_path/URL, no duplicate animation/document. Resolve opaque file_id via getFile, require same returned ID, safe relative path and bounded declared size; unsupported media fails closed.

## Media ownership and cleanup

Baseline: all `channels/media*_test.exs` and `channelsFlow_test.exs`.

- [x] **MED01 (B/E)** Maximum four attachments, 10,000,000 combined bytes, 10,000,000 per stored artifact, 100,000,000 total retained storage, 1000 artifacts. Stream-download cap enforced on received chunks, not just content-length/provider metadata. Deadline 45 seconds; at most two preparation jobs.
- [x] **MED02 (B/E)** Artifact IDs opaque 32-character URL-safe random; private root 0700/file 0600; exclusive create, no caller filenames. Refuse root/file symlinks, traversal, nonregular files and quota exhaustion. Local path is absolute, derived only after admitted ID validation.
- [x] **MED03 (B/E)** Discord downloads only HTTPS exact cdn.discordapp.com/media.discordapp.net, port 443, no userinfo, /attachments path; validate provider/channel/message/attachment identity and source-channel CDN path first. Reject deceptive hosts, other ports, foreign identity, redirects and provider filenames as authority.
- [x] **MED04 (B/E)** Telegram download URL constructed from guarded current token + server-resolved relative path, no traversal/double-dot/absolute path. No model URL or path enters download. Retry/redirect disabled and 15-second request bound.
- [x] **MED05 (B/E)** Sniff bytes, not extension/content type. PNG/JPEG/WebP <=5MB becomes supported Pi image `{type,data,mimeType}` and transport file deleted. GIF/large image/document/unknown bytes remain generic private artifact path in prompt; never execute attachment automatically.
- [x] **MED06 (B/E)** Durable artifact ownership registered **before bytes written**, tied to exact task/event. Rejected registration creates no file. Successful retained documents remain linked across restart and prepared-input clearing; inline artifacts do not leak.
- [x] **MED07 (B/E)** Later failed attachment cleans earlier partial documents; timeout/task death/owner restart/revocation cleans only nonretained owned artifacts; failed deletions remain registered for retry. Don't delete unrelated files or keep a partial prepared input on failure.
- [x] **MED08 (B/E)** Stalled download cannot block ingress/control/disconnect; revoked route cannot dispatch after download finishes. A media failure becomes safe information delivery and failed event without a turn/reaction falsely claiming execution.

## Durable outbox, ordering and reactions

Baseline: `channels_test.exs`, deliveryProgress/reactions/operations suites and message controller tests.

- [x] **OUT01 (B/E)** Explicit send only to currently observed active binding route on verified connected credentials; allowlist entries alone grant no destination. Exact guild/thread required; standalone bridge can send without agent/session, but receipt and request-key dedupe scoped to bridge caller.
- [x] **OUT02 (B/E)** Same caller/key+same connection/normalized route/text returns original delivery even after duplicate invocation; changed payload returns 409. Another caller neither reads receipt nor collides in its key scope. Explicit delivery has null binding/epoch but snapshotted connection epoch and verified physical route.
- [x] **OUT03 (B/E)** Send-time checks cancel retired route/old connection epoch/changed credential; successful active-route replacement from binding reset remains usable for explicit destination. Bound replies/actions remain bound to their original epoch.
- [x] **OUT04 (B/E)** Persist parts, current_part, attempts and attempt history before each provider mutation. Use 1000-codepoint Discord /2000-codepoint Telegram split so surrogate-pair content stays within provider UTF-16 budgets. Successful part stores provider message key and advances once; restart after rate limit never resends already successful parts.
- [x] **OUT05 (B/E)** pending -> sending(part) -> sent / pending after rate limit / rejected / uncertain. Crash, transport ambiguity, task death, invalid provider receipt or 16-second send timeout records uncertainty; never replay ordinary uncertain effect. In-flight shutdown/disconnect may be uncertain, not falsely unsent.
- [x] **OUT06 (B/E)** Earlier pending/uncertain nonreaction delivery fences same physical destination across actors and reset bindings; Discord direct-thread and parent+thread routes share fence. Multipart messages cannot interleave. Different destination can progress; 429 cooldown applies to entire connection.
- [x] **OUT07 (B/E)** Bounded eight total sends, maximum two lifecycle reactions, preserve remaining reply capacity. Slow sends cannot block ingress/ACK/disconnect. Reaction ambiguity doesn't fence ordinary replies or later terminal reaction.
- [x] **OUT08 (B/E)** React only once execution actually starts (started_at), not admission: Telegram 👀 then 👍/👎; Discord add 👀 then remove 👀 and add 👍/👎. No reaction for rejected/unauthorized/preexecution-failed input; uncertain turn has no invented terminal outcome.
- [x] **OUT09 (B/E)** Reaction failure/429/timeout/restart ambiguity never causes replay or reply delay. Credential revocation/reset/disconnect suppress stale queued/future reactions; post-admission allowlist edits alone do not suppress legitimate existing reply/reaction.
- [x] **OUT10 (B/E)** Native capabilities empty regardless of legacy config/policy. Queued edit/pin aliases/role actions reject before HTTP; internal conversation thread creation does not globally enable `create_thread` tool action.

## Browser behavior and interaction checklist

Baseline: all `test/web_app_web/live/*_test.exs`, component suites, templates, `assets/js/{app,composer}.js`. Record separate browser and packaged Electron N evidence; API tests do not prove these workflows.

- [ ] **UI01 (B/E)** Rail remains distinct from right session menu, unassigned access retained, selected agent scopes both conversation list and automation links; open historical/disabled automation conversation directly. Empty state and new general conversation work without projects/plugin/takeover controls.
- [ ] **UI02 (B/E)** Create agent via name/instructions form, field-level validation, save to `/?agent=id`; edit/archive confirm, archived badge/history retained and new-session control disabled. Missing edit ID safely redirects with error. Preserve persisted optional overrides even though current baseline form doesn't expose them.
- [ ] **UI03 (B/E/P)** Catalog paging works beyond 100 and resets on agent/search/archive change; pin/archive/rename maintain identity/activity. Search/archive/pin controls required by plan need explicit new UI evidence because baseline template omits them.
- [ ] **UI04 (B/E)** Delete is two-step inline confirmation; active conversation deletion navigates home, deleting another refreshes list. Referenced automation session deletion shows error without losing history; missing transcript doesn't prevent allowed metadata deletion.
- [ ] **UI05 (B/E)** Desktop has fixed rail/right menu and constrained scrolling; mobile header fixed, menu opens/closes/backdrop dismisses with correct aria-expanded/labels; composer/header remain reachable, no horizontal clipping. Test narrow viewport, long names/messages and keyboard focus.
- [ ] **UI06 (B/E)** Enter submits prompt when idle; while active Enter steers immediately through hidden steer submitter, Alt+Enter normal follow-up queues durably; visible Send performs normal submission. Shift+Enter/IME Enter do not submit. Trim empty input, enforce 100KB, clear only on accepted submission; definite rejection restores draft and visible error.
- [ ] **UI07 (B/E)** `/` picker filters names/descriptions case-insensitively, arrows wrap, Enter/Tab inserts without dispatch and preserves suffix, Escape dismisses without losing text, empty state shown; slash commands forwarded unchanged in every submission mode. Command discovery failure doesn't disable chat.
- [ ] **UI08 (B/E)** Steering/follow-up queued messages shown and clear when processed. Escape while active/picker hidden invokes abort+restore: steering then follow-up then existing draft joined by blank lines. Stop halts session; offline banner/resume can restart safely without replay.
- [ ] **UI09 (B/E)** Render Markdown/fenced code, user bubble vs unbubbled assistant, thinking/tool disclosures, indexed streaming text and partial tool updates. Group intermediate work with nested activity and final reply outside group; missing partial tool record is omitted rather than crashing; preserve expanded state across deltas/resync.
- [ ] **UI10 (B/E)** Each visible user/assistant/work text has copy button; success and clipboard failure feedback. Expanded skill XML replaced by readable skill invocation. Peer receipt renders human-readable answer and permanent untrusted-context warning; malformed/nontext receipt falls back to original instead of data loss.
- [ ] **UI11 (B/E)** Failed assistant error remains after work turn and reconnect. Interruption banner distinguishes restored history from replay. Follow-bottom only if previously within 96px of bottom; reading earlier history doesn't jump; model/thinking controls don't overflow composer.
- [ ] **UI12 (B/E)** Model change sends provider/modelId then refreshes allowed thinking levels; current selection retained; thinking command errors don't falsely save. Cold/offline read does not launch discovery/Pi; live options available only for active runtime. Async settings discovery displays loading/error and retains saved unavailable model option.
- [ ] **UI13 (B/E)** select/confirm/input/editor dialogs render appropriate actions/prefill/placeholders; cancel/submit and stale responses safe. Editor-text hint updates draft, title hint updates page title. Navigation unsubscribes old session; stale old-session events never appear in new conversation.
- [ ] **UI14 (B/E)** Settings general/secrets/channel links work; saving defaults persists model/thinking; invalid save leaves saved state. Switching settings section discards unsaved edits without invented guard. Secrets page lists keys/UTC update times and delete confirmation only, no saved values or generic secret-entry form.
- [ ] **UI15 (B/E)** Channels has separate Telegram/Discord forms, token password field and exact allow list only, safe connection status/error. Failed token/IDs never echo token; switching integration resets form. Do not add legacy destination/transport/native-permission form fields.
- [ ] **UI16 (P)** Run same synthetic conversation (create, send, streaming/final text, stop, resume, reopen persisted history), agent/settings navigation and a failure case in web **and packaged Electron**. Record launched binary, build, URL/backend port, screenshots/console/network, persisted database effects, and graceful shutdown. A Vite page or mocked Electron import alone is not packaged runtime verification.

## Operations, architecture and tool boundary

- [ ] **OPS01 (B/E/P)** Replace supervision with explicit serialized per-session/channel owners, bounded send/media/admission workers, recovery scans and graceful process-tree shutdown. Test kill at before-intent/after-intent/before-effect/after-effect-before-receipt boundaries; don't simply reset every running row to queued.
- [x] **OPS02 (B/E/P)** Keep safe logs/errors and dashboard operational visibility (requests, route/LiveView-equivalent operations, DB timing, process/worker health). Legacy test/dev telemetry disabled; production endpoint blank disables export; default config/log rotation behavior documented. No secrets in logs or telemetry.
- [x] **OPS03 (P)** Domain uses ports, not Fastify/React/Electron/Drizzle/fs/Pi concrete adapters; entrypoints call domain only. Dependency-cruiser rejects forbidden imports, cycles, UI/backend coupling and private cross-domain access; only bootstrap wires concrete layers. Run whole-project Atlas after concurrent writes stop.
- [x] **OPS04 (B/E)** Preserve 14 tool names: automationList/Get/Create/Update/Delete; list_bots/send_bot_message/bot_message_status/list_threads; channelStatus/channelAction/messageDestinations/messageSend/messageStatus. Exact schemas, loopback URL/PORT rules, bridge headers, request-key derivation, redirect rejection, cancellation and no automatic mutation retry.
- [x] **OPS05 (B/E)** Channel root object schema exposes finite action fields to providers (including Anthropic conversion); action-specific validation occurs before network. Host toolCallId is unchanged request_key and oversized key rejects. Response size/redaction/private file behavior needs both standard and long temporary-path coverage without weakened security assertions.
- [x] **OPS06 (P)** Fresh npm install, strict TypeScript, Oxlint, format check, Vitest, Playwright, dependency-cruiser, build/package/native-binding rebuild and installed Electron smoke all pass in CI. Retain non-Elixir checks; remove active Mix/BEAM CI only after checklist complete. Archived legacy is reference-only, not a runtime dependency.

## Test quality and baseline test catalog

A replacement case must assert the outcome: persisted row/state, count of external mutations, exact recipient/destination, emitted event sequence, preserved file/history and failure cleanup. Mock only transport/process boundaries; do not mock the use case being tested. Concurrency tests need independent pooled writers or real serialized-owner contention, not sequential calls labeled concurrent. A passing schema test without adopted rows, a successful send without the no-replay crash case, or a rendered button without its action is insufficient.

The following complete declaration catalog is legacy **E** evidence, not N evidence. Parameterized declarations expand into the 413 executed cases. Auth/account entries are intentional migration exceptions as described above; their retained-table and execution-authority implications still apply. The inventory must not be used to claim all labels are accurate without checking their actual assertions (see the Send-button example).

388 ExUnit test declarations across 72 test files; parameterized expansion accounts for the larger execution count.

### `test/web_app/accounts_test.exs` — E passed; N pending

- L9: password verification, singleton registration, and invalid credentials
- L28: session credentials are hashed, expire, and can be revoked
- L41: API tokens validate names, are hashed, and revoke immediately

### `test/web_app/agent_fanout_test.exs` — E passed; N pending

- L6: does not deliver after a subscriber unsubscribes
- L16: delivers every update to a slow subscriber

### `test/web_app/agent_session_test.exs` — E passed; N pending

- L68: uses Pi resource discovery without loading the project directory as an extension
- L114: applies profile instructions and model defaults without changing shared access
- L152: peer context tracks the runtime profile and turn generation
- L206: blank profile model inherits Pi configuration
- L231: runs Pi without a Mix environment without changing the parent environment
- L268: discovers in order, keeps rejection nonfatal, and allows browser dialog responses
- L327: keeps a session usable when command discovery fails
- L351: caps event payloads before broadcasting
- L374: returns a canonical snapshot with its update sequence
- L394: forwards slash commands unchanged through every submission mode
- L429: handles Pi exiting before the first command
- L455: quarantines a child after an invalid protocol record

### `test/web_app/agent_state_test.exs` — E passed; N pending

- L6: assembles indexed text and thinking, and settles only on agent_settled
- L57: buffers tool-call arguments and replaces accumulated tool progress
- L102: starts, appends and replaces text and thinking blocks independently
- L119: finishes a preparing tool using the indexed id and ignores unsupported updates
- L144: keeps Pi queue updates for reconnecting clients and clears processed messages
- L162: uses message_end as the authoritative completed message
- L169: discovers the current thinking level
- L180: retains failed assistant messages after settling and hydrating
- L201: hydrates the discovered active status with compaction taking precedence
- L213: hydrates an interrupted restart without pretending it settled
- L220: command rejection does not change run state
- L225: keeps command discovery failures separate from session errors
- L236: bounds streamed delta and tool output events before fanout
- L250: keeps complete warm reconnect snapshots
- L265: retains every tool record from a long persisted session
- L289: retains every tool record from a long live session

### `test/web_app/agents_test.exs` — E passed; N pending

- L18: profile lifecycle broadcasts and archive retains identity
- L39: a stale settings update preserves archived_at
- L50: archiving a stale profile preserves newer settings
- L61: rejects duplicate creation after trimming but keeps names case-sensitive
- L73: rejects duplicate rename without changing the saved profile
- L82: trims names on creation and rename without changing instructions
- L108: schema omits key and enabled while retaining avatar, archive and audit fields
- L118: validates model identifiers and byte limits

### `test/web_app/architecture_test.exs` — E passed; N pending

- L30: each domain controller only calls its matching domain facade
- L52: domain internals are only called by their owning domain

### `test/web_app/automation_test.exs` — E passed; N pending

- L15: returns records from persistence APIs
- L33: rejects duplicate job names without changing existing automations
- L56: rejects invalid schedules even when disabled without persisting partial changes
- L83: validates every schedule before atomically replacing enabled jobs
- L97: replaces schedules with enabled automations only
- L105: uses the seconds parser and overlap setting

### `test/web_app/bot_automation_test.exs` — E passed; N pending

- L33: requires bot ownership and preserves the assigned bot and session
- L75: scheduled bot work reuses its session across success, failure and runtime restart
- L193: creates idle metadata for archived bots but does not run them

### `test/web_app/bot_messages_recovery_test.exs` — E passed; N pending

- L4: definitely rejected result retries and consumes only one delivery
- L36: pending delivery survives recovery and is sent once
- L65: sending delivery becomes uncertain on recovery and is never resent
- L97: wake limit counts consumed and uncertain reports across the whole tree
- L127: queued and completed work cannot deliver after its source session is deleted
- L158: interrupted continuation with consumed child reports fails rather than waiting forever
- L173: worker-only restart reconnects to live recipient without replaying its prompt
- L206: worker recovery preserves a reply captured before settlement
- L230: queued standing work replaces a deleted cached destination
- L251: restart fails interrupted and stopped messages without replaying them

### `test/web_app/bot_messages_test.exs` — E passed; N pending

- L4: validates unsupported host features and never admits partial invalid batches
- L20: executes recipient and persists completion and consumed delivery
- L69: a full tree returns duplicate receipts but rejects new work
- L92: depth limit follows parent links without a stored depth
- L108: reply none executes but disables result delivery
- L122: standing-new-standing rework preserves the standing history
- L155: deleted standing sessions are replaced for rework
- L179: nested parent is the dispatched message and cannot target its ancestor
- L224: standing work cannot reuse an earlier answer when a new turn has no assistant output
- L248: captures the current reply from events instead of conversation history
- L270: streamed runtime activity refreshes the tree watchdog without completing work
- L303: stalled trees fail without replaying recipient work
- L328: provider errors and extension-handled prompts are explicit failures
- L342: owed child reports prevent early parent settlement and resume after consumption
- L388: a teammate result never reopens an explicitly stopped sender

### `test/web_app/bot_messages_validation_test.exs` — E passed; N pending

- L6: message bounds count original Unicode code points, including whitespace and combining marks
- L17: optional text permits empty strings but rejects null, wrong types and oversized raw text

### `test/web_app/channels/admissionWorker_test.exs` — E passed; N pending

- L84: a held image fences later text only until admission, not until execution
- L138: pending messages and commands use ingress allowlist decisions
- L156: stop bypasses a held download and fences its older ordinary admission
- L199: recovery links a reserved source without a second enqueue and never replays ambiguity
- L229: real Pi startup leaves ingress and Registry responsive and reset deletes its unattached session
- L281: delayed credential notifications cannot revoke a currently matching connection

### `test/web_app/channels/connection_test.exs` — E passed; N pending

- L6: providers accept only their supported transport on create and update

### `test/web_app/channels/credentials_test.exs` — E passed; N pending

- L61: browser string IDs own and terminate the same adapter as integer IDs
- L87: malformed browser IDs cannot crash the shared coordinator
- L98: real connection structs cannot bypass fingerprint checks and replacement tokens never reach adapters
- L163: Discord identity is verified as a bot and pins its provider ID
- L181: a secret changed during identity verification cannot activate the old verification
- L193: alias secret refs cannot activate a second ingress owner for the verified bot
- L203: replacement token is never used by old authority and ingress retires its epoch
- L220: same-bot rotation requires reconnect and revokes the previous binding and epoch
- L249: a different verified bot requires a new connection
- L263: deleted secrets fail closed even without a REST mutation
- L273: identity HTTP does not hold the coordinator or block unrelated ingress

### `test/web_app/channels/deliveryProgress_test.exs` — E passed; N pending

- L51: multipart progress and attempt history survive recovery after a rate limit

### `test/web_app/channels/discord/client_test.exs` — E passed; N pending

- L18: send targets the snapshotted thread and disables mentions
- L42: rate limit is explicit and is not retried
- L53: ambiguous transport and server failures never look delivered
- L67: permission errors are safe actionable diagnostics
- L74: edit and reaction use escaped provider routes
- L102: upload sends admitted bytes with a server-derived safe filename
- L137: invalid destinations, oversized text, paths and unsupported operations fail before HTTP

### `test/web_app/channels/discord/conversations_test.exs` — E passed; N pending

- L85: a mention creates a durable thread before the first turn and sends replies there
- L133: existing threads use their real parent and never create nested threads
- L152: DMs retain per-sender sessions without mentions or thread creation
- L165: unauthorized actors, other bots and unmentioned parents cannot start work
- L184: authorized senders can bind threads under any parent without destination allowlists
- L198: an established thread rejects a foreign guild or unauthorized sender
- L220: channel discovery fails closed on denied access or a mismatched guild
- L234: reset cancels pending creation and its initial event
- L245: creation permission failures never run a turn or send to the parent
- L262: a wrong thread receipt blocks the initial turn
- L279: interrupted creation reconciles the deterministic thread ID without another POST
- L310: internal creation rejects nested threads and invalid input before HTTP
- L335: a create race reconciles the existing thread after Discord returns 400
- L361: thread lookup rate limits retain the pending delivery and block the turn
- L381: creation does not block Worker and attachments retain the source message channel

### `test/web_app/channels/discord/events_test.exs` — E passed; N pending

- L5: message normalization preserves provider identity and stable create dedupe across sessions
- L38: interactions derive actor and never persist the interaction token
- L54: edits and reactions have cursor-scoped dedupe, anonymous deletes fail closed
- L75: Gateway owns a supervisor lifecycle with connection-scoped options

### `test/web_app/channels/discord/interactions_test.exs` — E passed; N pending

- L63: Gateway ACK precedes admission; /status is normalized and tokens never enter ledger or ingress
- L90: unsupported commands ACK ephemerally without waiting on or admitting a turn
- L107: allowed senders can interact in destinations outside the legacy allow list
- L120: ambiguous ACK never retries or claims admission
- L134: sender restrictions, expiration and restart ambiguity fail before callback

### `test/web_app/channels/integration_test.exs` — E passed; N pending

- L46: save encrypts the token, connects, and admits only allowed senders in any destination
- L94: blank token reuses the first connection, migrates its secret, and clears removed options
- L125: token replacement reconnects with a fresh bot identity and retires old bindings
- L142: invalid input does not disconnect an active integration or leak a token
- L158: failed token replacement disconnects the old adapter and returns no provider details
- L178: missing tokens and provider failures return safe errors

### `test/web_app/channels/mediaIngress_test.exs` — E passed; N pending

- L52: provider identities survive normalization and persisted JSON; images use supported RPC fields
- L70: thread attachments keep their source identity after routing to the parent binding
- L81: JPEG and WebP go inline while larger images remain available by path
- L102: admitted media does not recheck sender or destination allowlists
- L111: foreign attachment path or metadata cannot cause downloads
- L129: provider filenames and content types do not override generic byte classification
- L145: Telegram getFile resolves provider IDs before giving Pi a local document path
- L193: combined generic attachment bytes are bounded and partial files are deleted
- L212: Telegram foreign identity, unsafe server paths and oversized files fail closed
- L253: a later failed attachment deletes documents retained by a partial preparation
- L267: GIFs and documents have readable absolute paths; plain text needs no download

### `test/web_app/channels/mediaOwnership_test.exs` — E passed; N pending

- L115: registration precedes bytes, and rejection creates no file
- L127: deadline kills a blocked download then reclaims earlier durable artifacts only
- L139: task death reclaims downloaded documents
- L148: owner restart kills its old preparation and recovers registered bytes
- L161: a document candidate is not retained when a later attachment dies
- L179: oversized download persists failure without prepared input or retained files
- L197: persisted document stays linked to its event and binding across restart and enqueue clearing

### `test/web_app/channels/mediaWorker_test.exs` — E passed; N pending

- L8: blocked media download does not block ingress or disconnect and cannot dispatch after revocation

### `test/web_app/channels/media_test.exs` — E passed; N pending

- L25: artifacts use private bounded storage and ignore caller filenames
- L46: path traversal, symlinks, oversize and quota exhaustion are refused
- L67: artifact count is bounded and a symlinked root is refused
- L79: downloads allow only exact Discord attachment hosts and do not follow redirects
- L105: downloads are admitted and streaming bodies are size bounded
- L122: unrecognized bytes are registered and stored as generic artifacts

### `test/web_app/channels/native_test.exs` — E passed; N pending

- L5: legacy configuration cannot enable native actions or role changes

### `test/web_app/channels/operations_test.exs` — E passed; N pending

- L64: automation admission fences the original binding epoch atomically
- L90: Discord parent-thread and direct-channel routes share a physical ordering fence
- L129: legacy queued edit and pin operations are rejected before HTTP
- L162: native pin aliases and configured policies cannot enable queued actions
- L194: outbox keeps bounded payloads and stable local deduplication

### `test/web_app/channels/poller_test.exs` — E passed; N pending

- L34: transient admission failure stops the batch and never acknowledges a higher offset

### `test/web_app/channels/reactions_test.exs` — E passed; N pending

- L171: #{provider} reacts only on execution start then #{outcome}
- L211: #{provider} hanging reactions reserve capacity for replies
- L270: #{provider} never replays ambiguous reactions or blocks replies
- L299: #{provider} reaction HTTP #{status} cannot stall a fast turn or reply
- L321: #{provider} restart preserves ambiguity and uncertain turns have no false outcome
- L354: #{provider} a turn rejected before execution gets no reaction
- L364: #{provider} changing #{field} does not suppress admitted replies or reactions
- L383: #{provider} #{revoke} authority suppresses queued and future reactions
- L406: #{provider} rejected and unauthorized inputs have no reaction effects

### `test/web_app/channels/telegram/media_test.exs` — E passed; N pending

- L5: largest photo, exact message/chat identities, caption handled separately, album ID only
- L32: all Telegram media kinds are projected without paths, URLs, or duplicate animation documents

### `test/web_app/channels/telegram/text_test.exs` — E passed; N pending

- L5: plain text rendering respects UTF16 and normalization trusts actual sender only

### `test/web_app/channelsFlow_test.exs` — E passed; N pending

- L112: a duplicate external event executes one real RPC turn and delivers its durable result
- L173: Telegram photo preparation reaches the real RPC image field and clears its transport copy

### `test/web_app/channels_test.exs` — E passed; N pending

- L97: connections default disabled and never infer public access
- L120: admission atomically deduplicates event and cursor with exact per-user routes
- L137: runtime result becomes durable ordered parts and a send receipt
- L170: reset fences admitted work and queued deliveries without reusing session
- L194: uncertain sends are never retried
- L209: 429 defers every delivery on the connection and never overtakes parts
- L236: legacy provider webhook connections cannot resume
- L249: polling admits updates before advancing its durable cursor
- L289: interaction acknowledgement is authorized and uncertain outcomes are not retried
- L306: recovery records interrupted provider effects as uncertain
- L328: disconnect retires session authority permanently across reconnect
- L357: disconnect stops the actual supervised consumer before reconnect
- L392: uncertainty blocks the physical destination across actors and binding resets only
- L454: multipart replies cannot interleave across actors at the same destination
- L480: an uncertain runtime turn can settle without redispatch
- L508: blocked sends do not block ingress, acknowledgements or disconnect
- L547: sender process death records uncertainty instead of retrying
- L574: informational messages do not enqueue runtime turns

### `test/web_app/file_log_config_test.exs` — E passed; N pending

- L4: does not configure the rotating file log handler in the test environment

### `test/web_app/freshSchema_test.exs` — E passed; N pending

- L42: migrations create the final schema without inserting data
- L69: existing agent jobs retain their prompt and get a dedicated session
- L89: standalone jobs block migration without losing their configuration

### `test/web_app/general_sessions_test.exs` — E passed; N pending

- L59: creates, catalogs, and reopens sessions in shared storage
- L81: deletion removes only metadata even when the transcript path is outside storage
- L102: passes profile and shared cwd to the worker and reuses a running archived agent
- L147: empty agent conversations persist a header and reopen without a first prompt
- L172: a live worker can receive its first prompt before its transcript file exists
- L188: registered history reopens in shared cwd without changing transcript
- L235: automation transcript files are allowed only for automation sources
- L245: failed cwd setup does not leave a persisted session
- L256: rejects invalid metadata identity and transcript paths

### `test/web_app/models_test.exs` — E passed; N pending

- L8: preserves the current model without duplicating available models
- L15: discovers models with the same RPC command without creating a session
- L37: reports missing and invalid executables

### `test/web_app/otel_log_exporter_test.exs` — E passed; N pending

- L4: formats application logs as OTLP JSON

### `test/web_app/piPackage_test.exs` — E passed; N pending

- L6: package resources use the checkout independently of automation skill lookup config
- L14: session context preserves bridge credentials and secret stripping for profile sessions
- L44: child context carries a profile ID only when associated and resources exist

### `test/web_app/remote_registry_test.exs` — E passed; N pending

- L6: derives the session name from its first prompt
- L14: keeps custom session names
- L20: keeps external session names
- L26: ignores blank prompts

### `test/web_app/rpc/framer_test.exs` — E passed; N pending

- L6: frames fragmented and combined LF records without splitting unicode separators
- L15: finishes one unterminated record and strips only its trailing carriage return
- L20: frames invalid UTF-8 without crashing before protocol validation

### `test/web_app/secrets_test.exs` — E passed; N pending

- L19: secrets are encrypted, write-only in listings, replaceable and deletable
- L39: unconfigured encryption and invalid names never persist plaintext
- L53: ciphertext is bound to its name and fails closed on tampering
- L62: missing or changed encryption key requires manually replacing existing secrets
- L78: loads a base64 key and rejects malformed or incorrectly sized keys without exposing them

### `test/web_app/sessions/catalog_test.exs` — E passed; N pending

- L6: automation navigation uses dedicated session IDs, including disabled jobs

### `test/web_app/sessions/claimConcurrency_test.exs` — E passed; N pending

- L7: concurrent claims across pooled SQLite connections reserve one turn per session

### `test/web_app/sessions/metadata_test.exs` — E passed; N pending

- L44: scopes, searches, pins and archives without mutating identity or activity
- L81: activity changes on accepted prompts and completion, not startup or metadata
- L101: missing explicit transcript never falls back to fresh session
- L109: external registration cannot overwrite agent-linked mapping
- L125: archived agents cannot create or restart workers and retain history

### `test/web_app/sessions/registration_test.exs` — E passed; N pending

- L27: registers canonical transcript identity without persisting project or cwd input
- L55: requires an existing regular transcript under the configured session root
- L76: canonical aliases cannot overwrite agent-linked session mappings

### `test/web_app/sessions/transcript_test.exs` — E passed; N pending

- L29: loads messages and tool results from a monitored run
- L89: loads a successful agent-linked transcript from configured session storage
- L105: rejects outside paths and symlink escapes from either storage root
- L126: rejects missing files and directories in either storage root
- L135: reads only the saved branch without starting Pi
- L160: rejects broken branches and session identity mismatches
- L180: missing explicit transcript stays mapped and is not replaced

### `test/web_app/sessions/turns_test.exs` — E passed; N pending

- L66: deduplicates persisted sources and rejects conflicting reuse
- L86: persists images and forwards documented ImageContent to Pi
- L116: rejects invalid images, extra input fields and payloads at admission
- L148: settled outcome preserves full assistant result for #{reason}
- L162: automation result reentry reuses a durable turn and full result
- L237: automation admission requires existing automation metadata owned by the agent
- L268: failed automation sources return their durable failure without another execution
- L302: deleting a queued automation session releases its waiting runner
- L336: claim reserves the SQLite writer before reading admission state
- L389: claim lock exhaustion keeps the Agent and queued turn for retry
- L429: concurrent claims admit at most one turn per session
- L456: claim does not mask other SQLite errors
- L486: admits one turn, persists full output before capped fanout, then releases queue
- L515: acceptance and agent_end are not completion; handled is explicit failure
- L532: a queued protocol response and agent_end never masquerade as completed execution
- L544: dispatch timeout is uncertain and reserves admission until explicitly cancelled
- L567: lost runtime is uncertain, never replayed; cancellation preserves later queued turns

### `test/web_app/settings_test.exs` — E passed; N pending

- L13: persists and normalizes model-only configuration and validates thinking levels
- L35: resolves defaults without overriding explicit values
- L53: new bot sessions and general sessions use project defaults

### `test/web_app/telemetry_config_test.exs` — E passed; N pending

- L4: does not configure telemetry in the test environment
- L9: instruments Bandit HTTP and Phoenix LiveView events

### `test/web_app/time_zone_test.exs` — E passed; N pending

- L18: defaults automation schedules to Berlin
- L24: uses the configured time zone for automation schedules
- L30: makes configured time zones available to the application

### `test/web_app_web/auth_test.exs` — E passed; N pending

- L10: all UI routes and dashboard require an administrator
- L24: login is public and includes a CSRF-protected form
- L30: sign in renews and clears the session, sign out invalidates it
- L50: login requires a valid CSRF token
- L58: authenticated administrator can reach the dashboard
- L62: API credentials authorize automation reads and writes
- L70: the single-administrator login budget is bounded and expires
- L90: wrong password never establishes a session
- L106: authenticated live access page creates a one-time token and revokes it
- L125: revoked browser session cannot send protected LiveView events
- L138: API rejects absent or invalid bearer tokens and ignores browser sessions
- L166: administrator and bridge tokens authenticate without permission tiers
- L221: provider HTTP callbacks are not exposed

### `test/web_app_web/bridge_test.exs` — E passed; N pending

- L7: bridge credentials authenticate shared API access and revoke with the execution
- L31: an execution dying without explicit revocation invalidates only its own credential
- L70: Pi receives only bridge context, never the deployment encryption inputs

### `test/web_app_web/components/peerReceipt_test.exs` — E passed; N pending

- L6: peer replies show readable text without provider metadata and keep the untrusted warning
- L29: plain failures and string content remain readable
- L38: malformed or nontext results never crash or silently discard the original

### `test/web_app_web/components/session_components_test.exs` — E passed; N pending

- L9: shows streamed conversations without legacy session groups or plugin controls
- L29: historical conversations remain clickable in the streamed sidebar
- L40: renders one direct automation session link without run history

### `test/web_app_web/controllers/automation_controller_test.exs` — E passed; N pending

- L15: requires an agent and exposes only prompt-based automation fields
- L64: bot and admin tokens share automation CRUD

### `test/web_app_web/controllers/bot_message_controller_test.exs` — E passed; N pending

- L68: session-bound bridge credentials admit messages and return the recipient report
- L102: API rejects forged sender fields and unsupported room routing without admitting work
- L122: all messaging endpoints reject absent, invalid and revoked credentials
- L135: authenticated tokens without a source session cannot route messaging
- L149: credentials cannot impersonate another session of the same bot

### `test/web_app_web/controllers/channel_controller_test.exs` — E passed; N pending

- L33: only session credentials authorize internal tools; obsolete API stays absent
- L46: general sessions remain session-scoped and unbound sessions have no authority
- L61: status returns binding capabilities and destination without secrets
- L163: native actions reject unsupported actions, destinations, paths and malformed payloads
- L183: finite native actions pass transport validation but unbound sessions gain no authority

### `test/web_app_web/controllers/dashboard_test.exs` — E passed; N pending

- L6: redirects /dashboard to the home page
- L12: renders the dashboard

### `test/web_app_web/controllers/error_html_test.exs` — E passed; N pending

- L7: renders 404.html
- L11: renders 500.html

### `test/web_app_web/controllers/error_json_test.exs` — E passed; N pending

- L4: renders 404
- L8: renders 500

### `test/web_app_web/controllers/messageController_test.exs` — E passed; N pending

- L63: standalone bridge discovers observed routes and scopes idempotency and receipts
- L100: worker delivers Telegram topics and observed Discord threads using the existing outbox
- L160: permissions, changed credentials, disconnect and stale connection epochs fail closed
- L196: send-time authorization cancels retired routes and stale epochs
- L229: legacy allowlists grant no route; observed Discord threads cannot claim an arbitrary guild
- L283: HTTP trust boundary rejects unauthenticated and malformed requests

### `test/web_app_web/controllers/page_controller_test.exs` — E passed; N pending

- L6: home offers a conversation without project selection

### `test/web_app_web/controllers/session_controller_test.exs` — E passed; N pending

- L32: registers a terminal session without project binding
- L55: creates a general conversation without project metadata
- L86: rejects an invalid Pi session ID
- L99: defaults the session name
- L109: updates the existing record when the session file is already registered
- L135: deduplicates simultaneous registrations by session file
- L154: rejects a session file outside the session directory
- L169: rejects a session file that does not exist
- L182: unsupported or incomplete registration bodies never launch Pi
- L209: a null session file is a registration error, not a new conversation

### `test/web_app_web/live/agent_live_test.exs` — E passed; N pending

- L89: keeps the chat header fixed on mobile
- L95: hides expanded skill content in the transcript
- L104: omits tool activity missing from incomplete persisted and live transcript data
- L120: groups live work and keeps the settled final reply outside it
- L146: renders a work disclosure with nested activity
- L172: shows copy controls below every user and agent text
- L202: renders agent replies without a message bubble
- L213: shows native feedback after copying a message
- L223: constructs a durable transcript item for a failed assistant turn
- L242: keeps a failed assistant turn visible after its work turn
- L266: renders discovered slash commands when the composer starts with a slash
- L283: submits settled browser chat input without ownership or a Send button
- L303: keeps a rejected prompt draft
- L313: queues normal input while active, keeps Steer immediate, and clears processed queue
- L351: applies the next delta and resynchronizes after a sequence gap
- L388: switches model and thinking level from the composer controls
- L428: unsubscribes and clears the previous session after navigation
- L451: aborts and restores queued messages to the composer
- L463: opens and closes the mobile session drawer

### `test/web_app_web/live/agent_workspace_test.exs` — E passed; N pending

- L24: creates, validates, edits and archives an agent
- L80: scopes the session list and confirms deletion without losing unassigned access
- L114: deletes a failed automation session with a missing transcript
- L136: keeps the agent rail separate from the right menu
- L148: pages beyond the first hundred conversations
- L164: offline render derives its agent and never starts Pi

### `test/web_app_web/live/automationNavigationLive_test.exs` — E passed; N pending

- L32: links only the selected agent's automations directly to persistent sessions
- L59: keeps disabled automations accessible under agents, not unassigned conversations
- L72: removes automation detail and run-history routes

### `test/web_app_web/live/channel_live_test.exs` — E passed; N pending

- L35: administrator authentication is required
- L39: integration menu shows only a token and allow list and keeps provider forms separate
- L88: invalid IDs and missing tokens do not save and never echo the token

### `test/web_app_web/live/secrets_live_test.exs` — E passed; N pending

- L15: secrets section lists keys without exposing values or an entry form
- L32: saved secrets remain actionable when entering and revisiting the section
- L44: missing deployment key does not affect ordinary configuration
- L55: request logging filters secret entries and login credentials

### `test/web_app_web/live/session_live_test.exs` — E passed; N pending

- L10: offers only general conversation creation
- L23: channel controls and status APIs are not routed
- L29: lists general and legacy conversations without project groups
- L60: opens and closes the mobile session drawer

### `test/web_app_web/live/settings_live_test.exs` — E passed; N pending

- L17: opens project settings from the rail and saves defaults
- L60: channels navigation opens the private connection manager
- L71: section navigation discards unsaved defaults without a guard
- L86: sidebar links open secrets and settings without integrations
- L97: shows invalid model without changing saved defaults

### `test/web_app_web/registration_test.exs` — E passed; N pending

- L16: login links to sign-up before setup and sign-up links back
- L25: sign-up creates one administrator and establishes a renewed browser session
- L38: invalid input shows field errors, retains email, and clears password fields
- L49: registration validates missing, malformed, oversized, and mismatched values
- L72: registration rejects seven characters and accepts eight
- L90: existing administrator closes sign-up without changing the account
- L102: concurrent first registrations cannot create a second administrator
- L113: a registration validated before setup loses the primary-key race safely
- L131: sign-up requires CSRF protection and rejects malformed request shapes
- L142: signed-in users go to the application instead of the login page

### `test/web_app_web/telemetry_test.exs` — E passed; N pending

- L10: includes Phoenix endpoint and router metrics
- L19: includes LiveView mount and handle event metrics
- L30: includes Ecto query timing metrics
- L40: includes VM metrics collected by telemetry poller

### `pi-package/tests/automations.test.ts`

- L70: sending instructions and explicit destination survive automation prompt storage — baseline passed; N pending
- L84: creation resolves the current agent and defaults enabled; explicit false stays false — baseline passed; N pending
- L96: unavailable or invalid current agent fails without sending a mutation — baseline passed; N pending
- L106: partial update preserves association regardless of current agent context — baseline passed; N pending
- L119: read and delete use existing API paths; delete handles empty 204 — baseline passed; N pending
- L131: HTTP validation and missing-job errors are visible, never retried — baseline passed; N pending
- L145: missing bridge credentials never send a request — baseline passed; N pending
- L160: the API defaults to localhost port 4000 — baseline passed; N pending
- L170: response errors redact reflected credentials while preserving validation details — baseline passed; N pending
- L186: transport and response-read failures do not expose credentials — baseline passed; N pending
- L213: redirects are rejected without retrying or disclosing the token — baseline passed; N pending
- L229: cancellation reports a clear failure — baseline passed; N pending
- L233: TypeBox schemas accept only job fields and positive IDs, without targeting or overrides — baseline passed; N pending

### `pi-package/tests/bot-messages.test.ts`

- L68: direct tools use loopback and PORT with authenticated session routing — baseline passed; N pending
- L91: forwards every optional field, including unsupported group_id for explicit server rejection — baseline passed; N pending
- L121: status encodes message IDs, preserves zero wait, and omits absent query fields — baseline passed; N pending
- L133: schemas match upstream bounds and reject impersonation, extra fields and camelCase aliases — baseline passed; N pending
- L173: missing session identity or bridge credentials fail without invoking fetch — baseline passed; N pending
- L194: missing PORT defaults to loopback port 4000 — baseline passed; N pending
- L209: HTTP failures are not retried and cannot disclose server error bodies — baseline passed; N pending
- L231: redirects fail without following or resending a mutation — baseline passed; N pending
- L247: pre-cancellation sends no mutation; response cancellation and timeout have uncertain delivery, no retries or leaked causes — baseline passed; N pending
- L290: cancellation or timeout after POST receipt never resends potentially delivered work — baseline passed; N pending
- L321: status preserves the wait timeout margin without claiming host support — baseline passed; N pending
- L331: invalid ports and network exceptions never leak causes or retry — baseline passed; N pending
- L357: response text is bounded and echoed credentials and session IDs are redacted — baseline passed; N pending

### `pi-package/tests/channels.test.ts`

- L35: scoped tools use exact loopback endpoints and host identity, never a destination — baseline passed; N pending
- L84: native schema is finite and rejects destination, guild, role and path escape hatches — baseline passed; N pending
- L120: host tool-call keys are forwarded unchanged and oversized keys fail before dispatch — baseline passed; N pending
- L140: missing session and malformed port fail before network access — baseline passed; N pending
- L155: errors and cancellation never retry a mutation or expose credentials — baseline passed; N pending
- L180: successful output is bounded and redacts host connection context — **long TMPDIR failed; standard TMPDIR passed**; N pending
- L191: registration exposes explicit messaging alongside bound native tools — baseline passed; N pending
- L207: explicit messaging works without session or profile and preserves threaded destination and identity — baseline passed; N pending
- L255: discovered routes with empty optional fields can be sent unchanged — baseline passed; N pending
- L278: explicit schemas require destination, positive IDs and bounded text, rejecting escape hatches — baseline passed; N pending
- L325: explicit tools require credentials and valid port, not session, before dispatch — baseline passed; N pending
- L356: explicit send failures are ambiguous, redacted and never retried — baseline passed; N pending
- L394: truncation and stream boundaries never expose partial bridge credentials — **long TMPDIR failed; standard TMPDIR passed**; N pending
- L413: every host-supported action validates and reaches the scoped API unchanged — baseline passed; N pending
- L455: action-specific validation rejects missing, excessive and unrelated fields before dispatch — baseline passed; N pending
- L484: Anthropic receives action names and fields instead of an empty tool schema — baseline passed; N pending
- L524: large discovery preserves destinations beyond the preview in a private redacted file — baseline passed; N pending
- L563: oversized responses remain bounded and disclose that the saved file is incomplete — baseline passed; N pending
- L581: standalone discovery responses remain bounded and redact credentials — **long TMPDIR failed; standard TMPDIR passed**; N pending
