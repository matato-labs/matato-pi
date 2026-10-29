# Electron + web migration plan

## Goal and constraints
- Baseline: `simplify-agent-automations` at `56ad467` (newer than this planning checkout's `9c180ad`); planning only, preserving every current non-authentication feature, contract, relationship and data workflow.
- Omit signup, login, logout, administrator accounts, access-token management, and their screens; these are the only intentional feature exclusions.
- Electron is the desktop shell, not the web server: one shared backend runs locally for desktop or as a private service for browser access; Pi executes on that backend's machine.
- Architecture fit: retain the existing domain boundaries and entry point → domain service → storage flow; do not put database access or agent execution in UI components.

## Technologies
- npm with package-lock.json and npm scripts; TypeScript strict mode throughout; Oxlint (`oxlint`), TypeScript checks, and a formatter as separate checks.
- Electron + Electron Forge for desktop packaging; React + Vite + React Router + Tailwind CSS for the same desktop/browser UI.
- Node.js backend + Fastify for HTTP/JSON and WebSocket events replacing Phoenix controllers, LiveView events, and PubSub.
- Drizzle ORM + Drizzle Kit + SQLite (`better-sqlite3`): retain SQLite rather than introducing a database conversion; rebuild native bindings for Electron's ABI where applicable.
- Reuse Matato Pi's actual Croner scheduler/watcher and Pi CLI; do not introduce another automation engine. npm manages packages; Bun is needed only for separately used Matato skill hooks, not app automation execution.
- Vitest for TypeScript contracts/domain tests and Playwright for browser/Electron parity tests; preserve upstream Matato's Bun test suite.

## Folder structure
```text
src/
  desktop/                 # Electron main, sandboxed preload, backend lifecycle
  server/                  # Headless bootstrap, HTTP routes, WebSocket transport
    api/                   # Existing /api and /api/internal contracts + UI commands
    webhooks/              # Backend-only ingress, only if needed; never inside UI
  ui/
    components/            # Shared composer, transcript, navigation, forms
    screens/
      sessions/            # List, search, pagination, pinned/archived conversations
      conversation/        # Live agent session and interaction dialogs
      agents/              # Agent list/create/edit/archive
      # Automation navigation opens conversation/ using its persistent session
      settings/            # Models, thinking, secrets, channel integrations
      diagnostics/         # Operational equivalent of LiveDashboard
    hooks/                 # UI hooks, distinct from HTTP webhooks
  domain/
    agents/                # Profiles and archival rules
    sessions/              # Registry, metadata, durable turns, state, fanout
    automations/           # CRUD, immutable agent/session ownership, Matato adapter
    botMessages/           # Agent-to-agent ledger, threads, delivery workers
    settings/              # Configuration, overrides, secret policies
  channel/
    discord/               # Gateway, interactions, conversations, transport
    telegram/              # Polling, normalization, rendering, transport
    ingress/               # Binding, admission, commands, bounded media preparation
    delivery/              # Durable outbox, parts, attempts, ordering and recovery
  storage/                 # Drizzle schema/migrations/repositories, encryption, files
  pi/                      # CLI/RPC process owner, framing, commands, bridge context
pi-package/                # Existing Pi extensions/skills; preserve tool contracts
scripts/                   # Migration, packaging and verification commands
tests/                     # Contract, recovery, integration and UI tests
```

## Database and file parity
- Inventory both `20260411000000_createSchema.exs` and `20260412000000_agentAutomations.exs` under `priv/repo/migrations`, Ecto schemas, repository calls, configuration keys and transcript/media paths.
- Preserve `settings`, `configuration`, `secrets`, `agents`, `remote_sessions`, `automations`, `session_turns`, `bot_messages`, `channel_connections`, `channel_bindings`, `channel_events`, and `channel_deliveries`.
- Preserve final-schema columns/defaults, IDs, timestamp precision, JSON/binary formats, foreign-key actions, indexes and transactions; automations require agent_id and unique session_id referencing remote_sessions; parts/attempts stay embedded.
- Keep existing encrypted secrets readable with the existing key/format; preserve private file permissions, storage environment overrides, canonical transcript identity, branch selection, and media ownership/cleanup.
- Back up database, keys, transcripts and artifacts; stop writers; apply the agent-automation migration on a copy first (assign/delete standalone jobs; removed overrides cannot be restored), then baseline Drizzle without rerunning creation; retain legacy auth tables.
- Verify row counts, relationships, decoded values and transcript references; retain a rollback copy and never run Phoenix and the replacement as competing owners of one database.

## End-to-end behavior to port
- Sessions: general/agent conversations, external registration, canonical deduplication, open/resume/stop/delete, names, pins, archives, search, pagination and activity ordering; automation rows appear only for the selected agent and link directly to /sessions/:id.
- Conversation: prompt/steer/follow-up, queued drafts and abort/queue restoration, model/thinking selection, streaming text/thinking/tools, Markdown/code/copy, work expansion, extension dialogs and editor/title hints.
- Pi: preserve current RPC commands/events and JSONL framing, response correlation, model discovery, transcript replay, snapshot/sequence resynchronization and bounded subscriber fanout.
- Turns: persist input/source key before dispatch, deduplicate full text/image input, admit one active turn per session, preserve queued/dispatching/running/waiting/uncertain/terminal behavior, cancellation and rejected-turn retry; repeated automation runs append to the same history.
- Agents/settings: profile names/avatars/instructions/model/thinking, archival restrictions and retained history; global defaults/overrides and encrypted secret create/read/delete without exposing keys to renderers or child environments; automation execution inherits its agent's configuration.
- Bot messaging: discovery, durable receipts/status/results, parent links, standing/fresh threads, source-session/generation ownership, deduplication and result delivery back to the originating session.
- Channels: encrypted credentials, verified bot identities, connect/disconnect, allowed senders, credential rotation/revocation, epochs, durable binding/event admission, recovery and provider cursors.
- Discord: Gateway intents/resume, mentions creating public conversation threads, existing-thread binding, shared thread sessions, per-sender DMs, interaction ACK/expiry and exact-thread reconciliation; never fallback-send uncertain thread creation.
- Telegram: long polling, per-sender routes, durable offset advancement, provider-aware rendering, attachments and media identity; retain `/help`, `/status`, `/stop`, `/new`, `/reset`; scheduled outbound messages use verified explicit destinations saved in the prompt, never automatic forwarding.
- Media/delivery: limits, quotas, deadlines, safe hosts/paths, inline images vs stored documents, cleanup, processing/outcome reactions, multipart progress, rate limits, backoff and physical-route ordering.
- Preserve uncertain-send non-replay and stale-authority fencing; native model-callable actions remain disabled exactly as today. Port failures/rejections as well as successful paths.
- Replace OTP supervision with explicit backend-owned process/task lifecycles, keyed session/connection serialization, durable recovery scanners, bounded queues and graceful process-tree shutdown; do not substitute untracked timers.
- Port operational logging, errors, telemetry/export configuration and dashboard diagnostics; Phoenix-only developer mailbox tooling needs no production replacement because authentication mail is excluded.

## API exposed to Pi and UI
- Preserve `/api/automations` GET/POST and `/api/automations/:id` GET/PUT/PATCH/DELETE, plus POST `/api/sessions`; automation responses include session_id and omit removed model/thinking/monitor/use_skill fields; preserve validation/errors.
- Preserve `/api/internal/`: GET `message-destinations`, `message-status`, `channel-status`, `agents`, `bot-messages`, `threads`; POST `message-send`, `channel-actions`, `bot-messages`.
- Retain every registered tool in `pi-package/extensions/{automations,channels,bot-messages}.ts`; update transport/base URL discovery without renaming tools or changing their payload contracts.
- Add explicit HTTP commands and sequenced WebSocket subscriptions for existing LiveView-only operations; both desktop and browser use these same domain services and event projections.
- No user authentication. Keep backend-owned per-child agent/session context via a private process-bound bridge rather than trusting agent-supplied identity; replace current bearer-token transport and test ownership/revocation parity.
- Bind HTTP to loopback by default, enforce Host/Origin and browser request protections, disable permissive CORS, and keep Electron contextIsolation/sandbox on and nodeIntegration off.
- A no-auth API trusts local callers; remote access requires a genuinely private network boundary. It is not safe to publish this agent-control API to the Internet.

## Exact Matato automation integration and gaps
- Reuse `/home/leon/workspace/projects/matato-pi/worker/{scheduler,watcher}.ts` through a pinned package/export integration, not a copy or T3 scheduler; reuse process-tree cancellation where compatible with RPC ownership.
- Keep SQLite authoritative; use the watcher's injectable loader for a Matato config projection and the scheduler's injected run callback to dispatch into the app's durable session service. No competing JSON source of truth.
- Create the job and its own idle automation session atomically; require an active agent, unique job_name and stable session_id; reject agent reassignment, detachment and caller-chosen session replacement.
- Every tick enqueues a new source-keyed turn into that existing session after verifying agent/source ownership; reuse its transcript across runs/restarts. Lazily create transcript files and clear failed-start mappings for safe retry.
- Preserve enabled=true and can_overlap=false defaults, five/six-field cron, reload failure retention and WEB_APP_TIME_ZONE (default Europe/Berlin); adapt Matato's local-time schedule factory rather than silently changing timing.
- Current jobs have no standalone execution, monitor mode, job-level skill/hooks/model/thinking, run-detail pages or run-count UI; do not reintroduce these via Matato's JSON-print runner or daily-session mode.
- Map snake_case fields to Matato camelCase only at the adapter; resolve required upstream model/thinking fields from agent/settings, use_skill=false and monitor=false, without adding removed fields back to app storage/API.
- Preserve automationList/Get/Create/Update/Delete contracts: creation injects trusted current-agent context; updates accept only job_name/schedule/user_prompt/enabled/can_overlap; lists are global, not agent-authorized views.
- Deleting/disabling a job does not cancel active work; deleting a job retains its session/history, while deleting its referenced session is blocked until the job is deleted. Preserve admission/uncertainty semantics even when can_overlap=true.

## Delivery and acceptance
1. Freeze a parity checklist from every router route, controller, LiveView handler, domain public function, schema and existing test; record auth-only exclusions explicitly.
2. Establish npm builds, Drizzle baseline/import checks and one shared backend; port storage/domain/Pi first, then channels/bot messaging and Matato integration, then UI and desktop packaging.
3. Translate existing tests into executable contract/state-machine fixtures; compare API responses, database mutations, emitted events, tool payloads and transcripts for the same inputs against Phoenix.
4. Test atomic job/session creation, same-history execution across ticks/restarts, lazy transcript retry, ownership/deletion guards and timezone/overlap; retain channel crash/media/revocation/uncertainty cases with mocked Pi/providers; smoke-test web/Electron separately.
5. Require npm typecheck/lint/test/build, upstream worker tests, migration/rollback verification and a complete signed-off feature matrix before switching; never use live automation jobs or real provider sends as validation.
