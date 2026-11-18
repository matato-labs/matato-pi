# Sessions integration

Import the factory and public types from `src/domain/sessions/index.ts`. The domain imports no database, filesystem, Pi adapter, server, or UI implementation.

## Wiring

```ts
const pi = createPi({
  workingDirectory: workspaceRoot,
  packageRoot,
  customPackageRoot,
  databasePath, // included in the instruction-only database restriction
  bridge, // issue(sessionId, agentId, generation), updateGeneration(sessionId, generation), revoke(sessionId, generation?)
  baseUrl: () => boundServerUrl,
});
const sessions = createSessions({
  repository: createSessionsRepository(database.sqlite),
  transcripts: createTranscripts({ sessionRoot, storageRoot, workingDirectory: workspaceRoot }),
  pi,
  getAgent: (id) => agents.get(id),
  resolveSettings: (profile) => {
    const value = settings.resolve(profile ?? {});
    return { model: value.model, thinkingLevel: value.thinking_level };
  },
  autoStart: false,
  onEvent: (sessionId, generation, event) => {
    /* durable event already persisted */
  },
  onTurn: (turn) => {
    /* synchronous durable admission/result hook; arrange asynchronous error handling */
  },
  onExit: (sessionId, generation, error) => {
    /* admitted work is uncertain */
  },
  onError: (error) => logger(error),
});
// Only after HTTP listen has supplied the actual URL:
sessions.start();
// During application shutdown, stop both owners before closing storage:
await Promise.all([sessions.close(), pi.close()]);
```

`createSessionsRepository` comes from `src/storage/sessionsRepository.ts`, `createTranscripts` from `src/storage/transcripts.ts`, and `createPi` from `src/pi/index.ts`. Required native dependency: `better-sqlite3` (plus its TypeScript definitions). Pi itself remains an external executable; no SDK dependency or model calls are needed by tests.

## Bot workspace and custom resources

Application startup creates `workspace/` and `custom-pi-package/` inside the configured data directory. New Pi sessions use the workspace as their working directory; new transcript headers record that directory. Existing transcripts remain unchanged, and Pi resumes them in their recorded working directory. Startup instructions tell bots to use absolute workspace paths for task artifacts. Both the bundled package and the custom package load at session startup.

The custom package starts with `extensions/`, `skills/`, and a `package.json` manifest. Startup never overwrites existing custom files or manifests. Bots can add `extensions/*.ts` and `skills/<name>/SKILL.md`; restart a session to load new resources. Local package dependencies are not installed automatically. Custom resources are shared by bots in this application data directory and extensions execute with the Pi process permissions.

Startup instructions encourage task completion, files, scripts, and workspace SQLite databases. They forbid direct access to the application database and its WAL, SHM, and journal files, directing bots to application tools instead. This is an instruction, not a filesystem sandbox or security guarantee.

## Public methods

| Method                                                                         | Result / behavior                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get(id)`                                                                      | `Session \| null`                                                                                                                                                                                                                                                                                                 |
| `list(filters?)`                                                               | `Array<Session>`; no filters returns the complete catalog ordered by update time. Filters support `agentId` (null returns no records), `archived`, literal case-insensitive `search`, `limit` (1–100), `offset`; filtered lists use pin/activity ordering.                                                        |
| `createForAgent(agentId, options?)`                                            | `Promise<Session>`; reuses the bot's existing session, including archived history. Options: `identity`, `start` (default true), optional durable `turn: {sourceKey,sourceKind,input}`. Legacy `id`, `name`, `source` are ignored. `start:false` does not spawn Pi or create a transcript.                         |
| `register({session_file,pi_session_id?,name?})`                                | `Session`; canonical lookup of an already bot-owned transcript. Never imports history or changes existing metadata.                                                                                                                                                                                               |
| `open(id, {identity?}?)`                                                       | `Promise<Snapshot>`; shared single-flight startup/resume. Missing mapped files never become new conversations. Archived agents cannot restart.                                                                                                                                                                    |
| `stop(id)`                                                                     | `Promise<void>`; confirms process-tree termination before cancelling admitted and queued work.                                                                                                                                                                                                                    |
| `delete(id)`                                                                   | `Promise<void>`; rejects bot-session deletion before stopping work. Archive the bot or session instead.                                                                                                                                                                                                           |
| `updateMetadata(id,{name?,pinned_at?,archived_at?})`                           | `Session`; unrelated fields cannot mutate identity/activity.                                                                                                                                                                                                                                                      |
| `rename(id,name)`, `pin(id,pinned=true)`, `archive(id,archived=true)`          | `Session`                                                                                                                                                                                                                                                                                                         |
| `command(id, RpcCommand)`                                                      | `Promise<RpcResponse>`; low-level RPC including steer, abort, model/thinking and discovery. A rejected RPC returns `success:false`; transport failure throws. Normal web/automation/channel/bot prompts should use `submitTurn`, not raw `command({type:'prompt'})`.                                              |
| `respond(id, DialogResponse)`                                                  | `Promise<void>`; only the currently pending dialog ID is accepted.                                                                                                                                                                                                                                                |
| `snapshot(id)`                                                                 | `Snapshot` (`{sequence,view}`); defensive copy of runtime state, or validated saved-branch replay without spawning Pi.                                                                                                                                                                                            |
| `subscribe(id, listener)`                                                      | Unsubscribe function; listener may return a promise. Subscribe **before** taking the initial snapshot. Gaps or `resync` require a fresh snapshot. Subscriber queues are capped at 128 records / 2 MiB.                                                                                                            |
| `subscribeCatalog(listener)`                                                   | Unsubscribe function for metadata changes.                                                                                                                                                                                                                                                                        |
| `peerContext(id)`                                                              | `{agent_id,generation,status}`; throws if inactive. Generation rotates at each `agent_start`; bridge credential scope advances without replacing the running child's token.                                                                                                                                       |
| `submitTurn(sessionId,sourceKey,sourceKind,{message,images?,channelContext?})` | Durable `Turn`, synchronously committed before dispatch. Global source-key dedup compares session, kind and complete input.                                                                                                                                                                                       |
| `getTurn(id)`, `bySource(key)`                                                 | `Turn \| null`; full uncapped results and original image input.                                                                                                                                                                                                                                                   |
| `waitTurn(id,{signal?}?)`                                                      | `Promise<Turn>`; resolves for completed/failed/cancelled/**uncertain**; rejects on deletion or service closure. Aborting the wait does not cancel execution.                                                                                                                                                      |
| `cancelTurn(id)`                                                               | `Promise<Turn>`; stops the owning runtime before releasing admission; preserves later queued turns.                                                                                                                                                                                                               |
| `cancelQueuedTurn(sessionId,turnId)`                                           | `Turn`; synchronously cancels only an owned queued web turn in an immediate transaction. Missing, foreign-session, or non-web turns throw `Turn not found`; any non-queued status throws `Turn is no longer queued`. Never stops the runtime or cancels admitted work. Publishes a turn notification immediately. |
| `retryTurn(id)`                                                                | `Turn`; only failed turns with an explicit `response.success === false` can be retried. Never replays uncertain work.                                                                                                                                                                                             |
| `availableModels(id?,current?)`                                                | `Promise<Array<Model>>`; standalone discovery uses `--no-session`, preserves an unavailable current model.                                                                                                                                                                                                        |
| `availableThinkingLevels(id)`                                                  | Pi's model-specific supported levels.                                                                                                                                                                                                                                                                             |
| `runAutomation(agentId,sessionId,prompt,sourceKey?)`                           | `Promise<void>`; validates ownership, executes a fresh independent session per new source key, queues successful results for the bot standing session, and stops the run runtime.                                                                                                                                 |
| `runAutomationResult(agentId,sessionId,prompt,sourceKey?)`                     | `Promise<{turn_id,session_id,result}>`; returns the isolated run identity and full stored result. Reusing an explicit key returns its durable result without reexecution and retries idempotent result delivery. Delivery includes a bounded text excerpt and run/turn references.                                |
| `start()`, `scan()`                                                            | Start the scanner / trigger a scan. `autoStart` defaults true. Submissions remain queued until `start()` when disabled.                                                                                                                                                                                           |
| `close()`                                                                      | Idempotent `Promise<void>`; stops owned processes, disables scanning/fanout, releases waiters. It does not close the injected database.                                                                                                                                                                           |

## Queued web message controls

`DELETE /api/ui/sessions/:id/queue/:turnId` returns 204 after `cancelQueuedTurn` commits. It returns 404 for a missing session or turn, a foreign-session turn, or a non-web turn; stale/admitted/terminal turns return 409. Session event subscribers receive the updated snapshot through the immediate turn notification. Editing can cancel first, then restore the message to a local draft; no dispatched work is changed.

## Trusted turn context

Channel admission builds `TurnInput.channelContext` from the authorized provider event. It replaces any prepared-input context. This context is stored in the existing turn-input JSON and participates in source-key deduplication; no SQL migration is required.

```ts
channelContext: {
  platform: 'telegram' | 'discord',
  actorId: string, // Stable platform ID, not a name or an ID claimed in message text.
  actorType: 'user' | 'bot' | 'chat' | 'unknown',
  audience: 'private' | 'shared' | 'unknown',
  channelId: string,
  guildId?: string,
  threadId?: string,
}
```

Dispatch sends `RpcCommand.hostContext = { origin: turn.source_kind, channel?: channelContext }`. Origins include `channel`, `web`, `automation`, `automation_result`, `bot_message`, and `bot_result`. Only channel turns can carry channel context. Raw prompt commands use origin `web` and cannot supply channel identity. HTTP prompt, steer, and follow-up schemas reject both context fields; neither field is accepted from message text.

The Pi adapter must expose `hostContext` as host-owned model context, separate from untrusted prompt content. An extra stock Pi RPC field alone does not expose it to the model. Only `actorType: 'user'` supplies a user-memory identity, keyed by `(platform, actorId)`. Chat and bot IDs are not user IDs. Unknown audiences do not authorize private-memory disclosure. Telegram uses provider chat type and sender identity; Discord guilds are shared, while a missing guild alone does not prove a private audience. Historical turns without this optional context remain valid and must not gain an inferred identity.

## Internal secret retrieval

Settings → Secrets can save new values through `PUT /api/ui/secrets/:key`. Names are percent-encoded; dot-only names use `/api/ui/secrets/_?key=.` (or `..`) to avoid browser path normalization. New-name saves send `If-None-Match: *`, which returns 412 if the exact name already exists. Replacement requires explicit UI confirmation and omits that precondition. Only metadata is returned by UI reads. Secret drafts stay in memory and the masked value clears after saving.

The bundled Pi tool `getSecret({key})` calls `POST /api/internal/secrets/get`. The route accepts only `{key: string}` and returns `{key, value}` with the exact plaintext value. The key is an exact, nonempty name of at most 255 user-perceived characters (Unicode graphemes), as in `settings.putSecret`. Spaces, punctuation, uppercase letters and Unicode are accepted without trimming, normalization or path interpretation. Extra body fields and all query parameters are rejected.

The request needs a bridge bearer credential and an exact `x-matato-pi-session` header for a live session owned by an active bot. Session ownership, runtime generation, credential revocation, and bot status are checked before body parsing and again before decryption. Standalone credentials and unassigned sessions cannot read secrets. Any active bot can read any named vault secret; there are no per-bot grants or internal list route.

Responses use `Cache-Control: no-store`, including failures. UI secret reads still return metadata only. This route returns raw secrets, not a secure proxy: callers can expose values to models, tool results, or transcripts. Do not log returned values.

## Contracts

- UI input, including the legacy `steer` HTTP command, enters the durable queue. Archived bots reject new turns and raw mutations; already admitted work can finish its pending dialog or be stopped.
- Bot creation atomically persists one idle session with a 12-character ID, the bot name and source `general`. Ownership is non-null, with one standing session per bot. Auxiliary `automation` and `history` sessions retain the same owner. Sessions never create botless records. Both bot-message thread modes reuse the owner's standing session. Each automation run uses a fresh independent session; its successful result enters the standing session as an `automation_result` turn. The standing session's response can use its configured channel route; isolated runs do not inherit that route. A crash before result submission requires retrying the same source key; no automatic result-delivery outbox exists.
- Records retain snake_case API names. Stored and public timestamps use standard ISO UTC strings.
- Input limits: 100 KB UTF-8 text, four PNG/JPEG/GIF/WebP base64 images totaling 14 MB encoded. Empty text is valid with images.
- Admission is an immediate SQLite transaction plus the existing unique partial index. Only `agent_settled` completes a run; acknowledgement and `agent_end` do not. Full assistant output is persisted before capped fanout/hooks.
- Startup recovery marks lost admitted turns uncertain, preserving their reservation. Cancellation is the explicit way to release it. Stop failure leaves it reserved. Deletion always rejects before stopping work, retaining metadata, turns, and transcript ownership. Failed startup also retains the bot's durable session.
- Pi owns ongoing JSONL persistence. The adapter creates an exclusive v3 header for empty sessions; it never duplicates Pi's message appends. Offline replay follows the final persisted branch and rejects identity mismatches, duplicate IDs, cycles, and missing parents.
- Snapshots retain editor/title hints with stable editor IDs, including safe pre-admission web failures; recovery never resubmits the restored draft. `queue.followUp` merges queued durable web messages with Pi's raw follow-up queue. Optional `SessionView.queued_turns: Array<{id:string;message:string}>` identifies only queued durable web turns in the same insertion timestamp/ID order; snapshots currently include it even when empty. Raw Pi queue entries have no durable IDs. An abort barrier blocks dispatch until the abort ACK; only successful abort cancels the web turns present when abort began. Other durable sources remain eligible. UI text/tool output is capped at 24 KB per string without truncating stored turn results.
- Bridge environment includes `WEB_APP_URL`, actual bound `PORT`, `API_TOKEN`, `MATATO_PI_BRIDGE_TOKEN`, `MATATO_PI_SESSION_ID`, and agent ID when applicable. Server/channel secrets and previous bridge credentials are removed from inherited child environments. Diagnostics redact complete lines before retaining an 8 KiB tail; raw lines over 8 KiB are omitted entirely rather than exposing a truncated credential. Chunk boundaries, multiline credentials, and bearer continuations remain redacted.
- `PiPort.close()` is required and fences/drains factory-owned model-discovery children. Discovery is single-flight and prompt-free (`--no-session`). A child whose stop failed remains owned and blocks fresh discovery children until cleanup is confirmed. Session runtimes remain owned by `sessions.close()`; application shutdown runs both cleanup paths concurrently with HTTP draining so pending model RPCs cannot hold shutdown until their deadline.
- Process-tree cleanup coalesces concurrent stops. Explicit retry is allowed only while the parent is still known alive; an already-exited parent cannot clear a tree-kill failure or trigger PID-only retries. Windows explicit stop invokes `taskkill /T /F` before closing stdin; exit notification waits for its callback. Adapter `onFailure` reports uncertainty without releasing runtime ownership; `onExit` means cleanup was confirmed. Native Windows/macOS execution remains a platform validation task; Windows delayed callbacks and live-parent retry are covered with mocks.
- Hook handlers must arrange their own asynchronous error handling; runtime event delivery itself stays synchronous and nonblocking.
