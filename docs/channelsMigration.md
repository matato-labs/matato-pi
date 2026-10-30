# TypeScript channel process

`src/channel/index.ts` exports `createChannels(dependencies)`. Construct one owner per database; call `await channels.start()` after wiring and `await channels.close()` during shutdown. `stop()` is the same shutdown operation. A stopped owner can be started again. Shutdown preserves connected configuration and history; explicit disconnect retires authority and advances its epoch.

## Bootstrap ports

- `repository`: `createChannelsRepository(appDatabase)` from `src/storage/channelsRepository.ts`; uses the existing `AppDatabase.sqlite`, exact four channel tables, JSON payloads and embedded part/attempt history. No new schema or migrations.
- `secrets`: `{ configured(): boolean, get(key): Promise<string|null>, put(key,value): Promise<void> }`. Wire the encrypted settings store, never plaintext configuration. The channel tables contain references and SHA-256 fingerprints, not tokens.
- `sessions`: `ChannelSessions` in `src/channel/types.ts`: `create`, `open`, `peerContext`, `submitTurn`, `getTurn`, `turnBySource`, `stop`, `delete`. Creation takes `{id,name,agent_id,source:'channel'}` and returns its actual ID before readiness. Adapt to general/agent creation as appropriate. `turnBySource` is necessary for crash reconciliation; `delete` is only used for unattached startup sessions. Turn adapters must carry `result` for completed direct channel turns; `ChannelTurnResult` accepts the public session message shape structurally. Image MIME types are a precise PNG/JPEG/GIF/WebP union.
- `providers.discord`: `createDiscordProvider({fetch,socket,findThread,readArtifact?})` from `src/channel/discord/index.ts`. `findThread(connectionId,guildKey,threadKey)` returns an active shared-thread binding (`scope_key === 'thread'`). Use the existing WebSocket implementation for `socket`. `readArtifact` must resolve admitted artifact IDs, never arbitrary paths; it is only needed to deliver pre-existing permitted uploads.
- `providers.telegram`: `createTelegramProvider({fetch})` from `src/channel/telegram/index.ts`.
- `createMedia`: `ports => createChannelMedia({...ports,root:mediaRoot})` from `src/channel/ingress/mediaBridge.ts`. The bridge supplies private files, bounded HTTPS transport, durable ownership and restart cleanup. Omitting this port fails attachment ingestion closed.
- Optional `now(): Date`, `onError(error: Error): void`. Errors emitted by the channel coordinator are fixed credential-free codes.

All concrete provider/media adapters remain outside the orchestration constructor. Gateway and poller sinks persist cursors, admit events, reserve Telegram callback ACKs and report terminal transport failures. A terminal provider failure blocks the connection, retires bindings and fences the epoch rather than leaving a silent `connected` owner.

## Public service

Settings: `listConnections()`, `status(id)`, `configureConnection(attrs)`, `saveIntegration(provider,token,allowedSenderIds)`, `connect(id)`, `disconnect(id)`. A blank integration token preserves the encrypted value. Ordinary reconnect pins bot identity; explicit integration-token replacement clears identity/cursor and verifies again. Only disconnected configuration is editable. There is intentionally no destructive connection/history deletion API, matching the baseline.

Tools:

- `messageDestinations()` returns verified active destinations without credentials.
- `sendMessage(caller,requestKey,destination,text)` creates or returns an idempotent explicit delivery. Destination is `{connection_id,channel_key,guild_key?,thread_key?}`. Conflicting content raises `ChannelError('idempotency_conflict')`.
- `messageStatus(caller,id)` enforces receipt ownership.
- `performAction({session_id,agent_id,generation},action)` supports only `status` and explicit `send`; native actions remain disabled.
- `channelStatus(context,deliveryId?)` checks live session generation and binding ownership.

Transport/operations: `receiveEvent(connectionId,epoch,event)`, `resetBinding(bindingId,expectedEpoch)`, `listBindings()`, `listDeliveries(limit?)`, `deliveryStatus(id)`, `tick()`, `recover()`, `flush()`. Rejections are typed `ChannelError` codes; HTTP adapters own envelope/status mapping and public field projection.

## Durable behavior

- Exact sender restrictions are checked before admission. Accepted work retains that ingress decision, but every effect is fenced by current connection credentials/epoch and binding epoch.
- Telegram routes are per sender/chat/topic. Discord DMs are per sender; guild thread histories are shared. Mention-created threads use the triggering message ID and require an exact parent/guild/thread receipt before session admission. An uncertain thread creation is reconciled by that exact ID on recovery, never by sending to its parent.
- Gateway heartbeat/identify/resume, bounded dispatch queues, reconnect limits, immediate interaction ACK deadlines and token-free reservation state are handled in provider adapters. Telegram polling advances durable offsets only after durable admission or deliberate ignore; opaque callback tokens do not enter event JSON.
- Four bounded admissions preserve per-binding ordering. `/help`, `/status`, `/stop`, `/new`, `/reset` are supported; controls can bypass stalled older preparation. Startup IDs are persisted before readiness, source-key recovery links existing turns, and ambiguous admission is never redispatched. Reset retains old history.
- Two bounded media jobs enforce provider identities, public pinned HTTPS addresses, no redirects/retries/decompression, byte/count quotas, deadlines, private file modes and opaque artifact paths. Registration precedes writes; recovery retries failed cleanup. PNG/JPEG/WebP are inline when small enough; documents and other content are passed as owned local paths, never executed.
- Eight bounded outbound jobs (at most two lifecycle reactions) persist an attempt before transport, preserve multipart ordering and receipts within each connection, apply provider rate limits/backoff, fence stale authority and never retry uncertain sends. Reactions use a separate lane. Legacy native mutations and automatic automation-output deliveries are rejected; durable `reply` deliveries remain supported.
- **Direct channel conversations receive their assistant replies.** Completed channel turns enqueue idempotent `turn:<id>` reply deliveries alongside lifecycle reactions. Scheduled automation results are not observed or forwarded by the channel process; sending those results requires deliberate `messageSend` or explicit send actions.
- Retained documents (`media_artifacts[id] === true`) are conversation history and survive disconnect, reset and restart. Cleanup reclaims only false candidate markers; revocation does not grant permission to delete retained history.

## Verification and limits

Run `npx vitest run tests/channels`, `npm run typecheck`, the root lint/architecture checks, `atlas report -f .`, and `atlas check -f .`. Tests use mocked HTTP/WebSockets/runtime ports, temporary SQLite databases and private temporary directories. No live credentials, provider sends, automations or worker jobs are needed.

Bootstrap/API/UI wiring and packaged Electron smoke coverage belong to their owning layers. Real provider permissions, privileged Discord Message Content intent and platform rate-limit behavior still require an operator-controlled deployment check. Injected asynchronous ports must honor cancellation; JavaScript cannot forcibly terminate arbitrary external promises, so late results are fenced and uncertain effects remain non-replayable.
