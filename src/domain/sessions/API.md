# Sessions integration

Import the factory and public types from `src/domain/sessions/index.ts`. The domain imports no database, filesystem, Pi adapter, server, or UI implementation.

## Wiring

```ts
const pi = createPi({
  workingDirectory: storageRoot,
  packageRoot,
  bridge, // issue(sessionId, agentId, generation), updateGeneration(sessionId, generation), revoke(sessionId, generation?)
  baseUrl: () => boundServerUrl,
});
const sessions = createSessions({
  repository: createSessionsRepository(database.sqlite),
  transcripts: createTranscripts({ sessionRoot, storageRoot }),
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

## Public methods

| Method                                                                | Result / behavior                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get(id)`                                                             | `Session \| null`                                                                                                                                                                                                                                                    |
| `list(filters?)`                                                      | `Array<Session>`; no filters returns the complete catalog ordered by update time. Filters support `agentId` (null means general), `archived`, literal case-insensitive `search`, `limit` (1–100), `offset`; filtered lists use pin/activity ordering.                |
| `createGeneral(options?)`, `createForAgent(agentId, options?)`        | `Promise<Session>`; options: `id`, `name`, `source`, `identity`, `start` (default true), optional atomic initial `turn: {sourceKey,sourceKind,input}`. `start:false` persists idle metadata without spawning or creating a transcript.                               |
| `register({session_file,pi_session_id?,name?})`                       | `Session`; canonical file deduplication. Existing regular file under session storage required; agent-owned mappings cannot be taken over.                                                                                                                            |
| `open(id, {identity?}?)`                                              | `Promise<Snapshot>`; shared single-flight startup/resume. Missing mapped files never become new conversations. Archived agents cannot restart.                                                                                                                       |
| `stop(id)`                                                            | `Promise<void>`; confirms process-tree termination before cancelling admitted and queued work.                                                                                                                                                                       |
| `delete(id)`                                                          | `Promise<void>`; referenced automation sessions are rejected before stopping work. Deletes metadata/turns, never transcript files.                                                                                                                                   |
| `updateMetadata(id,{name?,pinned_at?,archived_at?})`                  | `Session`; unrelated fields cannot mutate identity/activity.                                                                                                                                                                                                         |
| `rename(id,name)`, `pin(id,pinned=true)`, `archive(id,archived=true)` | `Session`                                                                                                                                                                                                                                                            |
| `command(id, RpcCommand)`                                             | `Promise<RpcResponse>`; low-level RPC including steer, abort, model/thinking and discovery. A rejected RPC returns `success:false`; transport failure throws. Normal web/automation/channel/bot prompts should use `submitTurn`, not raw `command({type:'prompt'})`. |
| `respond(id, DialogResponse)`                                         | `Promise<void>`; only the currently pending dialog ID is accepted.                                                                                                                                                                                                   |
| `snapshot(id)`                                                        | `Snapshot` (`{sequence,view}`); defensive copy of runtime state, or validated saved-branch replay without spawning Pi.                                                                                                                                               |
| `subscribe(id, listener)`                                             | Unsubscribe function; listener may return a promise. Subscribe **before** taking the initial snapshot. Gaps or `resync` require a fresh snapshot. Subscriber queues are capped at 128 records / 2 MiB.                                                               |
| `subscribeCatalog(listener)`                                          | Unsubscribe function for metadata changes.                                                                                                                                                                                                                           |
| `peerContext(id)`                                                     | `{agent_id,generation,status}`; throws if inactive. Generation rotates at each `agent_start`; bridge credential scope advances without replacing the running child's token.                                                                                          |
| `submitTurn(sessionId,sourceKey,sourceKind,{message,images?})`        | Durable `Turn`, synchronously committed before dispatch. Global source-key dedup compares session, kind and complete input.                                                                                                                                          |
| `getTurn(id)`, `bySource(key)`                                        | `Turn \| null`; full uncapped results and original image input.                                                                                                                                                                                                      |
| `waitTurn(id,{signal?}?)`                                             | `Promise<Turn>`; resolves for completed/failed/cancelled/**uncertain**; rejects on deletion or service closure. Aborting the wait does not cancel execution.                                                                                                         |
| `cancelTurn(id)`                                                      | `Promise<Turn>`; stops the owning runtime before releasing admission; preserves later queued turns.                                                                                                                                                                  |
| `retryTurn(id)`                                                       | `Turn`; only failed turns with an explicit `response.success === false` can be retried. Never replays uncertain work.                                                                                                                                                |
| `availableModels(id?,current?)`                                       | `Promise<Array<Model>>`; standalone discovery uses `--no-session`, preserves an unavailable current model.                                                                                                                                                           |
| `availableThinkingLevels(id)`                                         | Pi's model-specific supported levels.                                                                                                                                                                                                                                |
| `runAutomation(agentId,sessionId,prompt,sourceKey?)`                  | `Promise<void>`; validates immutable automation-session ownership and waits for durable completion.                                                                                                                                                                  |
| `runAutomationResult(agentId,sessionId,prompt,sourceKey?)`            | `Promise<{turn_id,session_id,result}>`; reusing an explicit key returns its durable result without reexecution.                                                                                                                                                      |
| `start()`, `scan()`                                                   | Start the scanner / trigger a scan. `autoStart` defaults true. Submissions remain queued until `start()` when disabled.                                                                                                                                              |
| `close()`                                                             | Idempotent `Promise<void>`; stops owned processes, disables scanning/fanout, releases waiters. It does not close the injected database.                                                                                                                              |

## Contracts

- Records retain snake_case API names; the SQLite adapter reads historical Ecto timestamps and writes Ecto-compatible SQL timestamps. Public timestamps are ISO strings.
- Input limits: 100 KB UTF-8 text, four PNG/JPEG/GIF/WebP base64 images totaling 14 MB encoded. Empty text is valid with images.
- Admission is an immediate SQLite transaction plus the existing unique partial index. Only `agent_settled` completes a run; acknowledgement and `agent_end` do not. Full assistant output is persisted before capped fanout/hooks.
- Startup recovery marks lost admitted turns uncertain, preserving their reservation. Cancellation is the explicit way to release it. Stop failure leaves it reserved. Deletion retains metadata, turns, and transcript ownership until process-tree termination is confirmed; failed deletion retains the record. An automation-reference preflight protects active work, and the final SQL foreign-key guard also rejects references added during shutdown.
- Pi owns ongoing JSONL persistence. The adapter creates an exclusive v3 header for empty sessions; it never duplicates Pi's message appends. Offline replay follows the final persisted branch and rejects identity mismatches, duplicate IDs, cycles, and missing parents.
- Snapshots retain editor/title hints with stable editor IDs, including safe pre-admission web failures; recovery never resubmits the restored draft. `queue.followUp` merges queued durable web messages with Pi's raw follow-up queue. An abort barrier blocks dispatch until the abort ACK; only successful abort cancels the web turns present when abort began. Other durable sources remain eligible. UI text/tool output is capped at 24 KB per string without truncating stored turn results.
- Bridge environment includes `WEB_APP_URL`, actual bound `PORT`, `API_TOKEN`, `PI_BOT_BRIDGE_TOKEN`, `PI_BOT_SESSION_ID`, and agent ID when applicable. Server/channel secrets and previous bridge credentials are removed from inherited child environments. Diagnostics redact complete lines before retaining an 8 KiB tail; raw lines over 8 KiB are omitted entirely rather than exposing a truncated credential. Chunk boundaries, multiline credentials, and bearer continuations remain redacted.
- `PiPort.close()` is required and fences/drains factory-owned model-discovery children. Discovery is single-flight and prompt-free (`--no-session`). A child whose stop failed remains owned and blocks fresh discovery children until cleanup is confirmed. Session runtimes remain owned by `sessions.close()`; application shutdown runs both cleanup paths concurrently with HTTP draining so pending model RPCs cannot hold shutdown until their deadline.
- Process-tree cleanup coalesces concurrent stops. Explicit retry is allowed only while the parent is still known alive; an already-exited parent cannot clear a tree-kill failure or trigger PID-only retries. Windows explicit stop invokes `taskkill /T /F` before closing stdin; exit notification waits for its callback. Adapter `onFailure` reports uncertainty without releasing runtime ownership; `onExit` means cleanup was confirmed. Native Windows/macOS execution remains a platform validation task; Windows delayed callbacks and live-parent retry are covered with mocks.
- Hook handlers must arrange their own asynchronous error handling; runtime event delivery itself stays synchronous and nonblocking.
