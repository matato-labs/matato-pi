# Electron + web migration plan

## Requirements
- Baseline: Elixir app plus `simplify-agent-automations` (`56ad467`). Port every feature below; preserve existing logic, processes, state transitions, workflows and failure/recovery behavior wherever possible. Change language/runtime, not product behavior.
- Keep the same HTTP methods, endpoints, payloads, responses, errors and final SQLite schema: tables, columns, IDs, defaults, relationships, constraints, indexes and data formats. Preserve transcripts, media and encrypted secrets.
- No user authentication: omit signup/login/logout and access management; retain existing auth tables during database adoption. Keep agent/session ownership checks and channel sender restrictions. The unauthenticated API must remain private.

## Tech stack
- npm + TypeScript strict mode; Node.js + Fastify + WebSockets for one backend shared by desktop and web.
- Electron + Electron Forge; React + Vite + React Router + Tailwind CSS for the shared UI.
- Drizzle ORM + Drizzle Kit + SQLite (`better-sqlite3`); retain existing data and rebuild native bindings for Electron where required.
- Pi CLI/RPC and existing `pi-package` tools; reuse Matato Pi's actual Croner scheduler/watcher, not a replacement scheduler.
- Oxlint, TypeScript checks, Vitest, Playwright and dependency-cruiser architecture checks, all run through npm scripts and CI.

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

## Clean layered architecture
- Execution flow: **endpoints/entry points → domain → storage/output**. UI uses the API; endpoints never access the database, filesystem or Pi directly.
- Domain owns use cases, workflow/state machines and repository/output interfaces; `storage`, `pi` and provider adapters implement them. Bootstrap wires implementations into domain services; domain does not import concrete adapters or Fastify/Electron/React/Drizzle.
- Channel ingress enters domain use cases; outbound channel/Pi/storage adapters implement domain interfaces. Preserve current channel workflows while keeping transport code separate from business rules.
- Use **dependency-cruiser** as the ArchUnit-style architecture check: fail CI on forbidden layer imports, adapter-to-entry-point dependencies, UI-to-backend imports, circular dependencies and cross-domain access to private modules; only bootstrap may wire layers directly.

## UI/UX parity — no redesign
- Preserve the current Phoenix UI/UX in both desktop and web: same screens, layout, navigation, labels, styling, responsive behavior and user workflows, except the explicitly excluded authentication screens.
- Keep interactions working the same: keyboard/focus behavior, composer shortcuts, drafts, scrolling, streaming updates, dialogs, confirmations, validation, loading/error/empty states and disabled controls.
- Use existing HEEx templates, components, CSS and JavaScript as the reference when porting to React; do not simplify, rearrange or add interaction steps.
- Capture baseline screenshots and interaction scenarios before migration; require visual comparisons and Playwright behavior checks at matching viewport sizes for browser and Electron before cutover.

## Features to preserve from Elixir
- **Agents:** list/create/edit/archive, names, avatars, instructions, model/thinking overrides, archival restrictions and retained history.
- **Sessions:** general/agent conversations, external registration, canonical identity/deduplication, names, pins, archives, search, pagination, ordering, open/resume/stop/delete and safe transcript-path/branch handling.
- **Conversation UI:** prompt/steer/follow-up, drafts/queue restoration, abort, model/thinking selection, streaming text/thinking/tools, Markdown/code/copy, expanded work, extension dialogs and editor/title hints.
- **Pi integration:** RPC commands/events, JSONL framing, command correlation, model discovery, transcript persistence/replay, snapshots, sequence resynchronization, bounded fanout, process ownership and secret-safe child environments.
- **Durable turns:** text/images, validation/limits, source-key deduplication, one admitted turn per session, queuing, waiting, cancellation, rejected-turn retry, terminal results and uncertainty handling.
- **Automations:** CRUD/tools, agent-required immutable ownership, atomic job/session creation, one persistent session/history per job, inherited agent settings, lazy transcript creation/retry, cron/timezone, enable/disable and overlap rules.
- **Automation behavior:** selected-agent navigation opens its conversation; deletion keeps history and does not cancel active work; referenced sessions cannot be deleted. Do not restore removed run pages, standalone execution or job-level skill/hooks/monitor/model/thinking fields.
- **Matato integration:** reuse its scheduler/watcher with a database-backed loader and injected durable-session execution; preserve defaults, reload failure retention and `WEB_APP_TIME_ZONE` (Europe/Berlin default). No second JSON source of truth or JSON-print/daily-session execution path.
- **Bot messaging:** bot discovery, standing/fresh threads, parent links, source-session/generation ownership, durable receipts/status/results, deduplication and result delivery to the originating conversation.
- **Channel management:** Discord/Telegram setup, encrypted credentials, verified bot identities, connect/disconnect, allowed senders, rotation/revocation, epochs, bindings, durable events/admission, cursors and recovery.
- **Discord:** Gateway connection/resume/intents, mention-created public threads, existing-thread binding, shared thread conversations, per-sender DMs, interaction ACK/expiry and exact-thread reconciliation without fallback sends.
- **Telegram:** long polling, per-sender routing, durable offsets, rendering and media normalization. Preserve `/help`, `/status`, `/stop`, `/new`, `/reset` across providers.
- **Media:** provider identity, safe downloads/paths, limits/quotas/deadlines, inline images, stored documents, artifact ownership and cleanup after failure/restart/revocation.
- **Delivery:** explicit verified destinations, scheduled sending through messageSend rather than automatic forwarding, reactions, durable outbox, multipart progress/attempts, ordering, rate limits/backoff, stale-authority fencing and no replay of uncertain sends; native actions stay disabled.
- **Settings/operations:** global defaults, overrides, encrypted secret management, logs, errors, telemetry/export and dashboard diagnostics. Replace OTP supervision with explicit bounded workers, serialized ownership, recovery scanners and graceful process-tree shutdown.

## Endpoint and database parity
- Keep `/api/automations` GET/POST, `/api/automations/:id` GET/PUT/PATCH/DELETE and POST `/api/sessions`, including persistent session_id and current automation tool contracts.
- Keep `/api/internal/` GET `message-destinations`, `message-status`, `channel-status`, `agents`, `bot-messages`, `threads`; POST `message-send`, `channel-actions`, `bot-messages`. Expose these to Pi through the existing tools with backend-owned execution context.
- Preserve browser page paths still present in the baseline; replace LiveView-only interactions with HTTP commands/WebSocket events without changing their workflows. Keep Electron sandboxing and browser Host/Origin protections.
- Preserve `settings`, `configuration`, `secrets`, `agents`, `remote_sessions`, `automations`, `session_turns`, `bot_messages`, `channel_connections`, `channel_bindings`, `channel_events`, `channel_deliveries`; parts/attempts remain embedded.
- Use both existing migrations as the schema reference; older databases must resolve standalone jobs before the agent-automation migration. Back up database/keys/files, validate on a copy, baseline Drizzle without recreating tables and retain rollback data.

## Migration, tests and CI
- Move **all Elixir/Phoenix code and supporting project files** into `legacy/elixir/`: lib, test, config, priv, Phoenix assets, mix.exs/mix.lock and Elixir-specific scripts/tooling. Archive only; the replacement must not depend on an Elixir runtime.
- Port existing tests into feature/API/schema/state-transition contracts; compare outputs, persisted mutations and events. Cover crashes, duplicates, concurrency, uncertainty, revoked credentials, media cleanup and automation session reuse; smoke-test browser and packaged Electron.
- At cutover, remove `.github/workflows/elixir.yml` and every Elixir/Mix/BEAM-dependent CI job, setup step and check in other workflows; replace them with npm checks/build/tests and dependency-cruiser. Retain non-Elixir checks independently and exclude archived code from active analysis/builds.
- Complete and verify the feature checklist before cutover; archive is reference material, not permission to drop logic. No live automation jobs or real provider sends during validation.
