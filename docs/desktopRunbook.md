# Desktop and web

The application is TypeScript. Electron and the private web server use the same services, SQLite database format, React UI and Pi tool contracts.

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

| Variable                      | Purpose                                                                                                                                                                                                                                                                                                                      |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PI_BOT_CONFIG`               | Data directory containing `pi-bot.sqlite3`, `channelMedia/`, and rotating `logs/web-app.log`. Both web and desktop default to `~/.config/pi-bot`. Electron's browser-profile directory is separate. Use a fresh directory for installation; incompatible schemas are rejected.                                               |
| `PI_CODING_AGENT_SESSION_DIR` | Allowed Pi transcript root; defaults to `~/.pi/agent/sessions`. Independent of the database directory.                                                                                                                                                                                                                       |
| `PI_BOT_SECRETS_KEY`          | Base64-encoded 32-byte encryption key for Node AES-256-GCM v1 secret envelopes; no older decryption formats are supported. Without it, encrypted credential operations are unavailable. Encryption and channel/server credentials are removed from Pi child environments; model-provider credentials remain available to Pi. |
| `WEB_APP_TIME_ZONE`           | Automation time zone; default `Europe/Berlin`.                                                                                                                                                                                                                                                                               |
| `PORT`                        | Web listener port; default 4000. Electron always uses loopback port 3000 and fails to start if it is occupied.                                                                                                                                                                                                                                                |
| `PI_BOT_EXECUTABLE`           | Optional Pi executable path; defaults to `pi`. Tests point this at a fixture executable, never a live model.                                                                                                                                                                                                                 |
| `PI_BOT_PACKAGE_ROOT`         | Optional override for the bundled Pi extension package directory.                                                                                                                                                                                                                                                            |
| `OTEL_ENDPOINT`               | OTLP HTTP collector base URL for logs/traces; empty disables export. Production defaults to `http://localhost:4318`; development defaults off.                                                                                                                                                                               |

There is deliberately **no user login/access management**. HTTP and WebSockets bind to loopback and reject foreign Hosts/Origins. Do not expose the port publicly; remote use needs a separately authenticated private ingress. Loopback is not per-user authorization: other local processes/users able to reach the listener are trusted, so an untrusted shared host is unsuitable. Process-lifetime bridge credentials still protect Pi's internal tools and source-session ownership. Provider sender restrictions and generation/epoch fencing remain enforced.

## Create the application database

Start with a fresh data directory. Existing incompatible schemas require a fresh install in a separate directory; keep the original data and backups untouched. There is no data import or upgrade path.

```sh
npm run db:migrate
# Or choose a separate data directory:
PI_BOT_CONFIG=/absolute/new/data npm run db:migrate
```

No source or destination arguments are required. The command creates `pi-bot.sqlite3` in `PI_BOT_CONFIG` (default `~/.config/pi-bot`) using the same schema setup as app startup. Repeating it validates the existing application database without clearing its data. Stop the backend before running it.

Despite its name, `db:migrate` performs initial schema creation and generic schema validation only; it is not a migration framework. Incompatible schemas fail without modification and are never automatically wiped, rebuilt or imported. Login/access-management tables are not part of the application schema. Stored and public timestamps use standard ISO UTC strings. `db:generate` generates SQL for review; generated files are not automatically applied by this command.

## Processes and workflows

- Agents retain profile settings/instructions and archived history. General, agent, external, bot and channel sessions share the durable session runtime.
- Automations remain agent-owned, with immutable ownership and one persistent session per job. Deleting a job leaves its conversation and does not cancel active work. Matato's scheduler/watcher cores use the database loader and durable execution—not a second JSON configuration or print-mode Pi process.
- Schedules use direct Croner native syntax, day-of-month/day-of-week **OR** matching and Croner's native DST behavior in the configured timezone. There is no compatibility normalization or custom gap/fold filtering. The actual Matato scheduler/watcher owns scheduling and overlap control.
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

Diagnostics report actual synchronous SQLite execution/preparation timing, counts, failures and maximum duration. Startup and private transaction-control statements are excluded, and an `exec` batch counts once. Pi stderr is redacted before bounded retention; oversized lines are omitted rather than risking partial-credential disclosure.
