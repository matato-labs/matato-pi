# Telegram and Discord integration

Phoenix owns provider connections, authentication, durable admission and delivery. Pi owns agent execution. The bundled channel extension calls the private HTTP bridge; it never receives provider bot credentials.

The UI requires an administrator login. Application APIs accept a valid administrator API token or process-lifetime Pi bridge token without permission scopes. Authenticated bots share automation CRUD access; profile association is not an authorization boundary. Explicit message tools require only a valid `PI_BOT_BRIDGE_TOKEN` and the server's configured `PORT` (default 4000), with no `PI_BOT_SESSION_ID`, profile or inbound binding. Session-bound native channel and peer-message tools still require matching live session context for routing and stale-runtime protection. Provider events arrive through Telegram polling or Discord Gateway; no inbound provider HTTP webhook is supported.

## Safe setup

1. Back up the database, Pi session files, private media directory and encryption key together.
2. Apply migrations with `mix ecto.migrate` before starting the application.
3. Open **Settings → Secrets** and store the bot credential under a descriptive secret name. `PI_BOT_SECRETS_KEY` must be configured for persistent encrypted secrets.
4. Open **Settings → Channels**. Configure the provider, transport (Telegram polling or Discord Gateway), secret reference, exact sender IDs and exact destination IDs. Select the agent explicitly where needed. New connections are disabled.
5. Review the effective restrictions and provider permissions before enabling and connecting. Never reuse one Telegram polling bot across independent deployments.
6. Use a disposable chat/server to verify text and files before allowing important work. A successful local test is not live-provider verification.

An accepted external message can invoke Pi tools with the host's filesystem and OS permissions. Separate conversations are not sandboxes. This integration adds no human approval workflow; static restrictions and least-privilege bot permissions are mandatory.

For inbound work and its bound replies/actions, sender and destination allowlists are checked only at ingress. Explicit sends are separately checked against the server-side configured destination allowlist at admission and before delivery; model-supplied destination fields do not grant authority. Accepted events are not checked against those lists again during media preparation, turn admission, commands, replies, reactions, or bound native actions. Connection state, credentials, generations, binding validity, and native action/member/role permissions remain enforced. Disconnect, reset, and credential rotation still invalidate stale routes; an allowlist change alone does not revoke previously accepted work.

## Transports and ingress

Telegram uses long polling only and needs outbound HTTPS, with no inbound callback route or header secret. If the bot previously used a webhook, remove that registration with Telegram's `deleteWebhook` API before connecting; Telegram does not allow `getUpdates` while a webhook is registered. Existing webhook connections must be disconnected and changed to polling; they are not resumed automatically.

Discord Gateway uses a pinned Nostrum revision with per-bot supervision. Enable the Message Content intent in the developer portal. Text permissions include View Channel, Send Messages and Read Message History; attachments, reactions and thread actions need their corresponding permissions. Do not grant Administrator merely to make an action work.

Discord inbound events use Gateway only. Inbound HTTP interaction endpoints and `config.public_key` are not supported. Existing Discord webhook connections must be disconnected and changed to Gateway; they are not resumed automatically. Clear any Interactions Endpoint URL in the Discord developer portal so interactions arrive through Gateway.

Outbound Discord messages, attachments, reactions and native actions still use the Discord HTTP REST API. Removing inbound HTTP webhooks does not remove outbound REST support.

No public provider callback route is needed. Keep browser, internal API, artifact and session-control routes private. Browser CSRF protection remains enabled.

## Explicit sending and scheduled results

The bundled extension exposes three tools through the private loopback bridge:

- `messageDestinations {}` calls `GET /api/internal/message-destinations`, returning `{destinations:[{connection_id,provider,label,channel_key,guild_key,thread_key}]}` for verified configured destinations.
- `messageSend {destination:{connection_id,channel_key,thread_key?,guild_key?},text}` calls `POST /api/internal/message-send`. Connection IDs are positive integers; text is nonempty and at most 4,000 characters. Preserve the selected guild/thread fields explicitly and omit absent optional keys. The extension adds `request_key` from the host tool-call ID, not model input. The result is `{id,state}`.
- `messageStatus {id}` calls `GET /api/internal/message-status?id=...`, returning `{id,state}` for a positive receipt ID.

Select a destination from discovery, or use the explicit `destination` in `channelStatus` to resolve “here” in a bound channel session. Pass only its connection/channel/guild/thread fields to `messageSend`, not discovery metadata such as `label` or `provider`. Resolve ambiguous channel/thread names with the user before sending or scheduling; never invent IDs. The server's configured allowlist remains authoritative, not a tool argument or profile association. Telegram topics require an allowlisted chat. Discord threads must be directly allowlisted or match an observed thread under an allowlisted channel; a supplied parent channel alone cannot authorize an arbitrary thread. Provider credentials remain server-side.

These tools work in unbound remote sessions and standalone or profile-associated automations. Save the chosen destination fields and an instruction to call `messageSend` in the automation's `user_prompt`: each run starts fresh and cannot infer the scheduling conversation's destination. There is no automation notification binding or automatic forwarding of automation output or the tool result. Existing inbound conversations retain binding continuity and automatic bound replies; explicit sending does not rebind a conversation. `channelStatus`/`channelAction` remain session-bound for native actions.

Explicit sends enter the durable outbox before provider I/O. Resetting an inbound conversation does not cancel these independent sends; disconnecting or rotating the connection still invalidates them. An admission receipt is not proof of delivery; inspect `messageStatus` from the same bridge process that sent it. Request identities and receipt access are scoped to that process's bridge credential. Requests have a 15-second timeout, reject redirects, redact bridge context, and limit response output to 16,000 bytes. There are no automatic tool retries. A repeated host request identity deduplicates admission, not external provider effects; a new tool call has a new request key and can duplicate delivery. If a send times out or its response is lost, delivery may have occurred: inspect a known receipt or reconcile before sending again. Interrupted provider attempts remain uncertain and are not replayed blindly.

## Native actions

The Channels form exposes Discord `native_actions`, `native_role_ids`, and `native_member_ids`. Native action names include `fetch_messages`, `search_members`, `create_thread`, `edit`, `pin`, `unpin`, and `delete_message`. Guild/member/role reads are also available when explicitly allowed. `list_guilds` and `list_channels` deliberately reveal only the current bound destination, not the bot's entire installation. Role changes additionally require the target member in the sender allowlist. These are static permissions, not per-action approval gates.

## Attachments

PNG, JPEG and WebP images up to 5 MB are passed directly to Pi as image input.
GIFs, PDFs, Word documents, video and other files are stored privately;
Pi receives a JSON-quoted absolute local path and can use its own file tools to
inspect them. Unsupported or larger image formats also receive a local path.
The host does not extract document contents or execute files. Available tools
determine which file formats Pi can actually interpret.
These paths are visible in session history; conversations are not filesystem sandboxes.

There are at most four attachments and 10 MB total per preparation. Files passed
by path remain available across restarts until explicitly deleted. Retained media
is capped at 100 MB/1,000 files; there is no automatic time-based purge.

Media is private under `$PI_BOT_CONFIG/channelMedia` (the application configuration root, not the automation JSON path). Tests use temporary storage. Download, storage and provider limits are enforced independently; an unavailable service must fail visibly rather than silently discard an attachment.

## Automatic processing reactions

Reactions are host-owned, not model actions: `react` is no longer supported by `channelAction`, and legacy `native_actions` entries do not enable it. On an actual Pi `agent_start` (not queue admission), Discord adds 👀; success removes 👀 then adds 👍, and failure removes 👀 then adds 👎. Telegram replaces its reaction with 👀, then 👍 or 👎. These apply to incoming messages with provider message IDs, not commands, or rejected events.

Completion means the agent turn completed, not that reply delivery succeeded. Cancellation after start uses the failure reaction only while the original route is still authorized. Reset, disconnect, disabled connections, and credential rotation suppress stale effects. Uncertain turns retain their last reaction until a definite outcome is known.

Reaction intents and attempts use the durable outbox independently of reply ordering and native-action permissions. Missing provider permissions, unsupported reactions, rate limits, and network errors do not block processing or replies. Reactions are best-effort with no automatic retry after rejection or ambiguity; a crash during a request can leave 👀 or a missing terminal reaction. Recovery can send a durably recorded but not yet attempted reaction; it never replays an ambiguous attempt. A short turn may finish between worker scans, so its start and terminal reactions can appear together shortly afterward. Requests already in flight cannot be recalled; delayed provider effects can leave stale reaction state. Existing turns without a recorded start are not backfilled.

## Delivery and recovery

- Provider event identity deduplicates incoming work; cursor progress follows durable storage.
- Ordinary turns share durable per-conversation admission with browser, agent-message and automation producers.
- Final assistant output is persisted before channel delivery is requested.
- Outgoing intent and attempt are recorded before network mutation.
- **Uncertain** means the effect may have occurred. It is not a failure that is safe to retry.
- A local unique key does not establish exactly-once delivery at an external provider.
- Reset, disconnect and credential rotation must invalidate stale authority without retargeting historical output.
- Preserve receipts and uncertainty evidence until explicitly reconciled. Do not delete records just to clear a blocked destination.

Outgoing delivery is one database record: `channel_deliveries` embeds ordered parts and each part's attempt history as JSON. `current_part` tracks progress; a part and its sending attempt are persisted together before provider I/O, and its receipt and progress advance together afterward. Recovery marks interrupted sends uncertain without replaying them. Multipart ordering, connection-wide cooldowns and the separate reaction ordering lane still apply.

Migration `20260717000004` copies existing parts, receipts, attempt histories and timestamps into their delivery before dropping `channel_parts` and `channel_attempts`. Rollback restores those tables and their contents with newly assigned internal IDs. Stop the application and back up the database before migrating; old and new application versions cannot share this schema. The migration rewrites delivery records, so allow maintenance time proportional to retained history. Retention remains unchanged; large histories make JSON updates more expensive.

The initial deployment model is one Phoenix node owning this SQLite database and these provider connections. Multiple independent pollers or unsupervised writers are unsupported.

## Remaining parity work

This implementation is not an exhaustive Hermes-parity release. Remaining work includes:

- Bounded persisted Discord missed-message backfill after an expired Gateway resume window.
- Native command registration, skill/model/agent pickers, richer requester-bound questions and per-binding configuration controls.
- Telegram native topic creation/restore and album grouping; media-group identity is preserved but albums are not merged.
- Rich formatting/streaming presentation and complete edit/delete feedback semantics.
- Model-callable artifact upload with explicit binding provenance; incoming files are accessible to Pi through host-generated local paths, not arbitrary download URLs.
- Configured time-based retention/purge and operator reconciliation of uncertain effects; current artifact quotas fail closed rather than silently deleting retained files.
- Deployment-wide execution budgets, per-connection ingress quotas, and richer provider liveness/competing-consumer diagnostics.
- Exhaustive pinned-source inventory and disposable-provider acceptance evidence.

## Verification and parity

The requested compatibility baseline is Hermes commit `c73cbcc4cbbdbfc7371a86287db1ff729f23837b`, not arbitrary third-party plugins. Installed source and fake-provider tests are not proof of live-provider compatibility.

Release verification must separately record:

- isolated DM/group/topic/thread routing and command policy;
- duplicated/replayed inputs and concurrency with browser/automation work;
- disconnect/reconnect, credential rotation and stale provider events;
- provider acceptance followed by lost receipts, rate limits and multipart ordering;
- native action permission failures and prohibited destinations;
- media admission and storage failures;
- scheduled-result origin and duplicate completion recovery;
- desktop/mobile settings smoke checks;
- actual Telegram/Discord text, supported media and reaction behavior in disposable destinations.

Required local checks:

```sh
MIX_ENV=test mix precommit
atlas report -f .
atlas check -f .
cd pi-package
npm ci --ignore-scripts
npm run check
npm test
```

Never run bundled live automation jobs as a smoke test. Provider credentials and a compatible deployment are required for live acceptance; missing evidence must be reported as unverified or blocked, never passed.

## Dependency advisories

Bandit was upgraded to 1.14.0 during integration to address the previous HTTP-server advisories. Dependency audits are not clean: the selected Nostrum dependency chain reports Cowlib 2.21.0/Gun 2.7.0 advisories for CVE-2026-43966, and the pinned Pi 1.2.0 package chain reports moderate/high findings involving Undici. No blanket ignore or forced incompatible Pi version change was applied. Review patched upstream compatibility before public deployment; passing tests and scoped request construction do not erase these advisories.
