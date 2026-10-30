# Desktop and web

The active application is TypeScript. Electron and the private web server use the same services, SQLite database format, React UI and Pi tool contracts. Phoenix is archived in `legacy/elixir/` for reference and rollback; it is not a runtime dependency.

## Develop and run

Prerequisites: Node.js 24+, npm, a C++ build toolchain for `better-sqlite3`, and an installed/authenticated Pi CLI. Linux desktop also needs the normal Electron/Chromium system libraries and a graphical session.

```sh
npm ci
npm run check
npm test
npm run build
npm start                  # private web server: http://127.0.0.1:4000
# Or, instead of the web server:
npm run desktop
```

`npm run dev` runs the backend TypeScript directly against the built UI; rebuild after UI changes. `npm run package` creates an unpacked native application; `npm run make` creates the distributable ZIP. Pi tools are bundled into `dist/piPackage` and extracted outside Electron's ASAR so the external Pi process can load them. Native SQLite is rebuilt for Electron during packaging. Linux x64 is the locally verified packaging target.

Do not start two backends against one database. The application holds an exclusive directory lease; a crashed owner's lease expires after two minutes. Graceful shutdown stops scheduling/adapters, closes Pi process trees, revokes bridge credentials, closes SQLite and releases the lease.

## Unconfirmed shutdown and manual recovery

If termination cannot be confirmed, Pi Bot closes HTTP/API ingress but **keeps SQLite and the directory lease**. Desktop displays an error instead of quitting; choose **Quit** again to retry. For a still-running web backend, send another `SIGINT` or `SIGTERM` to retry. A successful retry removes only its own quarantine marker and releases the lease. Do not restart to bypass this check.

Quit and signal protection is installed **before startup begins**. A quit during initialization fences new Pi admissions, skips remaining startup stages, and waits for in-flight initialization to settle before releasing ownership. Failed startup cleanup is retryable through the same Quit/signal actions even if no window or ready backend was returned. An unresponsive provider can leave cleanup pending; this is not confirmation that it stopped. Shutdown drains admitted HTTP handlers even after their sockets close, pending provider starts/verification, and provider-owned sink/ACK callbacks. Failed stop callbacks remain owned and are retried by the next explicit cleanup attempt; a disconnected status alone does not confirm termination. Prompt-free model discovery also owns a Pi child: failed termination blocks new discovery children and participates in the same shutdown/quarantine checks. Pi tree-stop retry is allowed while its parent is still known alive; an already-exited parent with unconfirmed descendants requires the manual recovery below, not a PID-only retry.

Before waiting for cleanup, the backend attempts to persist owner-only `shutdownQuarantine.json` inside `PI_BOT_CONFIG` (default `~/.config/pi-bot`). It contains only a random owner identifier, parent PID, version and shutdown-start time—no prompts, credentials or transcript paths. It survives parent exit and expired leases; startup checks it under the directory lease **before opening SQLite or starting workers**. A marker may remain after interrupted cleanup even when all children actually stopped: uncertainty is intentional, not a reason to replay work.

If retry is unavailable or still fails:

1. Stop automatic restarts. Preserve the marker and diagnostics. Do not start another backend or Pi process against these transcripts.
2. Identify the original backend and its owned Pi/tool descendants using OS process-tree information and your launch records. The marker PID is only a clue: PIDs can be reused, and orphaned descendants may no longer have that parent. Do not kill a process based only on the recorded PID or a broad `pkill pi` match.
3. Terminate **only positively identified owned processes** and confirm the complete tree has exited. If ownership cannot be established, keep quarantine; an operator-controlled machine restart (with automatic application restarts disabled) is the conservative way to ensure local orphan processes are gone.
4. Once the old backend and every owned descendant are confirmed gone, back up the data and transcript directories. Manually remove only `<data-directory>/shutdownQuarantine.json`. Let the directory lease expire (up to two minutes after the last update); do not delete a possibly live owner's `<data-directory>.lock`.
5. Start one backend. Review uncertain turns/receipts before explicitly resubmitting anything; cleanup and quarantine recovery never automatically replay work.

The marker protects interrupted/failed shutdown once written, not arbitrary crashes before shutdown begins. Pending or failed cleanup keeps a referenced Node handle so ordinary event-loop exit cannot silently release ownership—even if marker persistence failed and Pi has no active parent-side handles. Repair disk/permission/path problems and explicitly retry cleanup. Forced termination (`SIGKILL`, OS termination or power loss) combined with unwritable storage remains unavoidable uncertainty: do not restart until the manual process-tree checks above are complete. Do not manually edit/remove the marker while its owner is running. Linux/macOS sync its directory entry; Windows flushes the file but directory-entry crash durability depends on the filesystem.

## Configuration

| Variable | Purpose |
| --- | --- |
| `PI_BOT_CONFIG` | Data directory containing `pi-bot.sqlite3`, `channelMedia/`, and rotating `logs/web-app.log`. Both web and desktop default to `~/.config/pi-bot`. Electron's browser-profile directory is separate. Set explicitly when adopting a copied database. |
| `PI_CODING_AGENT_SESSION_DIR` | Allowed Pi transcript root; defaults to `~/.pi/agent/sessions`. Keep the original root when adopting absolute transcript paths. |
| `PI_BOT_SECRETS_KEY` | Existing base64-encoded 32-byte encryption key. Without it, encrypted credential operations are unavailable. Encryption and channel/server credentials are removed from Pi child environments; model-provider credentials remain available to Pi. |
| `WEB_APP_TIME_ZONE` | Automation time zone; default `Europe/Berlin`. |
| `PORT` | Web listener port; default 4000. Electron chooses an ephemeral loopback port. |
| `PI_BOT_EXECUTABLE` | Optional Pi executable path; defaults to `pi`. Tests point this at a fixture executable, never a live model. |
| `PI_BOT_PACKAGE_ROOT` | Optional override for the bundled Pi extension package directory. |
| `OTEL_ENDPOINT` | OTLP HTTP collector base URL for logs/traces; empty disables export. Production defaults to `http://localhost:4318`; development defaults off. |

There is deliberately **no user login/access management**. HTTP and WebSockets bind to loopback and reject foreign Hosts/Origins. Do not expose the port publicly; remote use needs a separately authenticated private ingress. Loopback is not per-user authorization: other local processes/users able to reach the listener are trusted, so an untrusted shared host is unsuitable. Process-lifetime bridge credentials still protect Pi's internal tools and source-session ownership. Provider sender restrictions and generation/epoch fencing remain enforced.

## Adopt existing data without destroying rollback data

1. Stop Phoenix and any desktop/web backend. Retain the original application, database, key, transcript tree and media directory together. Back up the complete data directory and transcript root, including SQLite WAL/SHM files if present; do not copy an actively written database with ordinary file copying.
2. Create a separate target data directory. Keep the **same encryption key** and original transcript locations, or move the full transcript tree and deliberately update its paths before use.
3. Validate and migrate a database **copy**:
   ```sh
   npm run db:adopt -- /absolute/original/pi-bot.sqlite3 /absolute/target/pi-bot.sqlite3
   ```
   Existing standalone automations must first be assigned an agent or deleted in the old application. The adoption command refuses them rather than inventing ownership. Agent-owned jobs receive their persistent session when upgrading the older schema.
4. Copy `channelMedia/` into the target data directory, preserving retained artifacts. Secure the directory and key with owner-only permissions. Supply `PI_BOT_CONFIG`, `PI_CODING_AGENT_SESSION_DIR`, and the original key when launching the replacement.
5. Verify the copied application's history/settings and disabled test jobs before enabling real connections or schedules. Enabled jobs and connected providers resume on startup. Do not use real scheduling or outbound sends as a migration smoke test.

`openDatabase` validates the final physical Ecto schema and uses Drizzle for query mapping. **Do not run `drizzle-kit push` against an adopted database.** It may rebuild tables due to differences between Drizzle's inferred primary-key nullability and Ecto's physical DDL. `db:generate` is for reviewed future migrations, not adoption.

To roll back, stop the replacement and use the untouched Phoenix database/key/files snapshot. Do not point Phoenix at the replacement's actively written copy. The migration does not remove account tables, transcripts, completed media or historical conversations.

## Processes and workflows

- Agents retain profile settings/instructions and archived history. General, agent, external, bot and channel sessions share the durable session runtime.
- Automations remain agent-owned, with immutable ownership and one persistent session per job. Deleting a job leaves its conversation and does not cancel active work. Matato's scheduler/watcher cores use the database loader and durable execution—not a second JSON configuration or print-mode Pi process.
- The Croner adapter preserves the former Quantum scheduling policy: day-of-month **AND** weekday, skipped nonexistent local times, and skipped ambiguous times on both sides of a DST fold. Legacy expressions are normalized for execution without rewriting the stored schedule. The actual Matato scheduler/watcher still owns scheduling and overlap control.
- Ordinary incoming channel conversations receive durable assistant replies. Scheduled automation output is **not** automatically forwarded: use `messageSend` with an explicitly discovered destination.
- Uncertain Pi admissions and provider sends are not automatically replayed. Inspect diagnostics and durable receipts before retrying; uncertainty means a side effect may already have happened.
- Channel tokens are encrypted. Rotation/revocation fences old workers and routes. Disconnecting/restarting does not remove completed transcript attachments.

## Verification

```sh
npm run check
npm test
npm run make
PI_BOT_ELECTRON_PATH="$PWD/out/Pi Bot-linux-x64/piBot" npm run test:electron
(cd pi-package && npm ci --ignore-scripts && npm run check && npm test)
atlas report -f .
atlas check -f .
```

The native suite launches the **packaged** app and exercises isolation, shared desktop/web storage, persisted settings/history, intermediate fixture streaming, rejected draft recovery, inline dialogs, durable queue cancellation/restoration, narrow-layout focus and the follow-bottom boundary. Browser smoke checks use the local Brave runner. Provider tests use mocked HTTP/Gateway transports and isolated databases, not live credentials.

The optional archived comparison requires Elixir and its dependencies; neither is required to run the replacement:

```sh
(cd legacy/elixir && MIX_ENV=test mix deps.get --check-locked && MIX_ENV=test mix precommit --max-cases 1)
PR10_LEGACY_PARITY=1 npm exec vitest -- run tests/legacyContractParity.test.ts
```

Serializing the archived suite isolates its global fixtures without disabling its own concurrency tests. The HTTP comparison covers its recorded requests, not every positive caller/provider context. See [parityChecklist.md](parityChecklist.md) for the preserved baseline inventory and [desktopVerification.md](desktopVerification.md) for evidence and remaining limits.

Diagnostics report actual synchronous SQLite execution/preparation timing, counts, failures and maximum duration. They do not invent Ecto pool queue/decode/idle measurements; startup and private transaction-control statements are excluded, and an `exec` batch counts once. Pi stderr is redacted before bounded retention; oversized lines are omitted rather than risking partial-credential disclosure.
