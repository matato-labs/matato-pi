# Telegram and Discord integration

Phoenix owns provider connections, authorization, durable admission and delivery. Pi owns agent execution. The bundled channel extension calls the private HTTP bridge; it never receives bot credentials.

## Safe setup

1. Back up the database, Pi session files, private media directory and encryption key together.
2. Apply migrations with `mix ecto.migrate` before starting the application.
3. Open **Settings → Secrets** and store the bot credential under a descriptive secret name. `PI_BOT_SECRETS_KEY` must be configured for persistent encrypted secrets.
4. Open **Settings → Channels**. Configure the provider, transport, secret reference, exact sender IDs and exact destination IDs. Select the agent explicitly where needed. New connections are disabled.
5. Review the effective restrictions and provider permissions before enabling and connecting. Never reuse one Telegram polling bot across independent deployments.
6. Use a disposable chat/server to verify text, files and voice before allowing important work. A successful local test is not live-provider verification.

An accepted external message can invoke Pi tools with the host's filesystem and OS permissions. Separate conversations are not sandboxes. This integration adds no human approval workflow; static restrictions and least-privilege bot permissions are mandatory.

## Transports and ingress

Telegram uses long polling only and needs outbound HTTPS, with no inbound callback route or header secret. If the bot previously used a webhook, remove that registration with Telegram's `deleteWebhook` API before connecting; Telegram does not allow `getUpdates` while a webhook is registered. Existing webhook connections must be disconnected and changed to polling; they are not resumed automatically.

Discord Gateway uses a pinned Nostrum revision with per-bot supervision. Enable the Message Content intent in the developer portal. Text permissions include View Channel, Send Messages and Read Message History; attachments, reactions and thread actions need their corresponding permissions. Do not grant Administrator merely to make an action work.

Discord HTTP interactions use the connection's `config.public_key`, a hexadecimal Ed25519 public key, not a secret. Exact raw request bytes and timestamp are verified. Gateway events do not use fictitious HTTP signatures.

Callback routes:

- `POST /api/providers/:connection_id/discord`

Keep normal browser, internal API, artifact and session-control routes private. Do not expose the entire `/api` namespace to make callbacks reachable. Browser CSRF protection remains enabled.

## Native actions and live voice

The Channels form exposes the Discord interaction public key and `native_actions`, `native_role_ids`, and `native_member_ids`. Native action names include `fetch_messages`, `search_members`, `create_thread`, `edit`, `pin`, `unpin`, and `delete_message`. Guild/member/role reads are also available when explicitly allowed. `list_guilds` and `list_channels` deliberately reveal only the current bound destination, not the bot's entire installation. Role changes additionally require the target member in the sender allowlist. These are static permissions, not per-action approval gates.

Live voice requires explicit connection configuration through the Channels facade while disconnected:

```elixir
connection = WebApp.Channels.status(connection_id)
WebApp.Channels.disconnect(connection_id)
WebApp.Channels.configure_connection(%{
  "id" => connection_id,
  "config" => Map.put(connection.config, "voice", %{
    "guild_id" => "yourGuildId",
    "channel_id" => "yourVoiceChannelId",
    "participant_ids" => ["yourUserId"]
  })
})
```

Use actual numeric provider ID strings. The voice destination must also be in `allowed_destination_ids`, and every participant in `allowed_sender_ids`. Reconnect only after reviewing the configuration; old bindings are retired. Joining does not start listening automatically. `channelAction` exposes `voice_join`, `voice_listen`, `voice_speak`, `voice_interrupt`, and `voice_leave` only to a bound participant in that guild. `channelStatus` reports safe call state with `live_verified: false`. Voice controls are process-lifetime operations, never automatically replayed or rejoined after failure.

Live voice is implemented but **not verified against a real Discord call**. The conservative pipeline drops unattributed, overlapping or discontinuous audio and requires an explicit rejoin after a changed voice session. It is not full multi-speaker Hermes parity.

## Optional speech services

Speech processing is off until explicitly configured. Credentials remain Settings references:

```sh
PI_BOT_STT_SECRET_REF=services.openai
PI_BOT_STT_MODEL=<chosen-transcription-model>
PI_BOT_TTS_SECRET_REF=services.openai
PI_BOT_TTS_MODEL=<chosen-speech-model>
PI_BOT_TTS_VOICE=<chosen-voice>
```

The current speech implementation uses OpenAI's fixed HTTPS audio endpoints. Configure only the services you want. Audio sent to speech providers leaves this machine and may incur cost; review the provider's retention policy. Do not assume native Pi audio/video RPC support: audio is transcribed before admission.

Media is private under `$PI_BOT_CONFIG/channelMedia` (the application configuration root, not the automation JSON path). Tests use temporary storage. Conversion requires `ffmpeg` with Opus support and GNU `timeout`. Download/conversion/provider limits are enforced independently; an unavailable service must fail visibly rather than silently discard an attachment.

## Automatic processing reactions

Reactions are host-owned, not model actions: `react` is no longer supported by `channelAction`, and legacy `native_actions` entries do not enable it. On an actual Pi `agent_start` (not queue admission), Discord adds 👀; success removes 👀 then adds 👍, and failure removes 👀 then adds 👎. Telegram replaces its reaction with 👀, then 👍 or 👎. These apply to incoming messages with provider message IDs, not commands, rejected events, or live voice segments.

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

The initial deployment model is one Phoenix node owning this SQLite database and these provider connections. Multiple independent pollers or unsupervised writers are unsupported.

## Remaining parity work

This implementation is not an exhaustive Hermes-parity release. Remaining work includes:

- Bounded persisted Discord missed-message backfill after an expired Gateway resume window.
- Native command registration, skill/model/agent pickers, richer requester-bound questions and per-binding configuration controls.
- Telegram native topic creation/restore and album grouping; media-group identity is preserved but albums are not merged.
- Rich formatting/streaming presentation and complete edit/delete feedback semantics.
- Model-callable artifact upload/read with explicit binding provenance; arbitrary paths are deliberately unavailable.
- Full concurrent-speaker voice behavior, ambient ducking/verbal acknowledgments and live encryption interoperability acceptance.
- Configured time-based retention/purge and operator reconciliation of uncertain effects; current artifact quotas fail closed rather than silently deleting retained files.
- Deployment-wide execution budgets, per-connection ingress quotas, and richer provider liveness/competing-consumer diagnostics.
- Exhaustive pinned-source inventory and disposable-provider acceptance evidence.

## Verification and parity

The requested compatibility baseline is Hermes commit `c73cbcc4cbbdbfc7371a86287db1ff729f23837b`, not arbitrary third-party plugins. Installed source and fake-provider tests are not proof of live-provider compatibility.

Release verification must separately record:

- isolated DM/group/topic/thread routing and command policy;
- duplicated/replayed inputs and concurrency with browser/automation work;
- disconnect/reconnect, credential rotation and stale callbacks;
- provider acceptance followed by lost receipts, rate limits and multipart ordering;
- native action permission failures and prohibited destinations;
- media admission, conversion, transcription and speech failures;
- voice speaker attribution, interruption, reconnect and cleanup;
- scheduled-result origin and duplicate completion recovery;
- desktop/mobile settings smoke checks;
- actual Telegram/Discord text, media, reaction and voice behavior in disposable destinations.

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
