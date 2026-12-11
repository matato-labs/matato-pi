# Test suite

Tests mirror `src/`: API scenarios belong in `tests/server/api/`, CLI scenarios in
`tests/cli/`, and UI snapshots and behavior tests in `tests/ui/`.
Shared infrastructure belongs in `tests/support/`, not in production modules.

```sh
npm ci
npm run check  # Typecheck, lint, format, and architecture checks.
npm test
npm run architecture
npm test -- --project features
npm test -- --project ui
npm test -- --project ui -u  # Review snapshot changes before accepting them.
```

The feature project builds the real UI once, then starts the actual CLI backend
for each scenario. Each test gets a temporary home, SQLite database, transcripts,
workspace, and an ephemeral HTTP port. HTTP and WebSocket connections are real.
The bed disables telemetry and isolates the user's Pi configuration. On Linux,
it points credential-store discovery at a nonexistent D-Bus socket. Tests do not
require a Pi installation or model credentials.

`test` in `support/fixtures.ts` owns startup and cleanup. `createConversation`
creates its agent and session through HTTP, with default input and optional
overrides. Extend an existing business scenario when it already covers the change.
Keep setup, actions, and assertions in distinct blocks.

```ts
import { createConversation, expect, test } from '../../support/fixtures.ts';

test('a trip request produces an answer', async ({ bed }) => {
  bed.pi.configure({ turns: [{ text: 'Visit Museum Island.' }] });
  const { session } = await createConversation(bed, { name: 'Trip planner' });
  const events = await bed.events(session.id);
  await events.waitFor((frame) => frame.type === 'snapshot');

  const response = await bed.request(`/api/ui/sessions/${session.id}/command`, {
    method: 'POST',
    json: { type: 'prompt', message: 'Plan a weekend.' },
  });

  expect(response.status).toBe(204);
  const answer = await events.waitFor(
    (frame) =>
      frame.type === 'change' &&
      Boolean(frame.change.messages?.some((message) => message.role === 'assistant')),
  );
  expect(answer).toMatchObject({ change: { messages: [{ role: 'assistant' }] } });
});
```

`support/pi/mockPi.ts` installs a test-only `pi` executable on the child PATH.
It runs the JSONL protocol over stdin/stdout and persists real transcript records.
Compose typed `PiScenario` data: model lists, command responses, and successive
turns with replies, events, held execution, rejection, or process exit. Configuration
applies to newly started workers; each worker starts at the first turn. It does not
interpret special prompt words. Unimplemented commands return explicit failures.
Use `bed.pi.commands()` to check delivery, not to bypass public entry points.
A turn can also contain `requests` to call the local internal HTTP API with its
real Pi bridge credential. Use `concurrentRequests` for simultaneous admissions.
Results appear as `http` records without credentials.
For multiple bots, set `sessions: { [session.id]: { turns: [...] } }` to give each
session its own worker script. Unspecified sessions use the default script.
`support/bots/fixtures.ts` composes bot pairs, messages, held turns, and per-session
protocol observations. Use it for delegation scenarios in `tests/domain/botMessages/`.
`support/bots/domainFixture.ts` uses real SQLite repositories with injected session
ports for generation races, transaction rollback, and result-delivery recovery.
These cases test durable state and submission counts, not actual process crashes.
Deletion scenarios inspect retained SQLite records through a read-only connection;
all changes still enter the public API. The database setup is unchanged.
HTTP observations also include the request method and actual response cache policy.
Pi transport has three core cases in `tests/pi/`: a fragmented Unicode reply,
malformed JSON without replay, and a lost acknowledgement. Set `wire` to
`fragmented` or `malformedJson`, or use `dropAcknowledgement`. The timeout case
waits for the real RPC deadline. Adversarial process-tree cases are excluded.

The bed closes sockets and waits for worker termination before deleting storage.
It keeps the directory if termination is unconfirmed. UI snapshot helpers seed the
API boundary, provide router context, and fix time and generated IDs. Wait for the
intended state, then snapshot real component markup. Do not snapshot helpers or
mock the component being tested. Behavior tests exercise real components and hooks
with controlled HTTP responses and `controlSession` socket delivery. They cover
submission guards, draft preservation, focus recovery, incremental updates, and
stale history after reconnect. Keep snapshots for rendered states and use direct
assertions for behavior.

## MatatoTesting replay

Run these suites only on a fresh, disposable fixture. They make real writes, and
some records (such as deleted bots and categories) remain until fixture shutdown.
The fixture uses the real CLI and built web UI, a temporary home and database,
and the existing local Pi, channel provider, and keyring simulators. It does not
use personal credentials. From the repository root:

```sh
npm ci
npx --no-install vite build
node --import tsx tests/support/matatoTestingFixture.ts
```

In another terminal, set `origin` to the printed loopback URL and run. Do not
rebuild the UI or run Vitest while replay is active; both can replace UI assets.

```sh
matato-testing describe --scenarios
matato-testing execute --all --origin "$origin" --verbose
```

Stop the fixture with Ctrl+C. Start a fresh fixture before replaying another
suite. For web replay, provision the pinned Playwright and Chromium versions
required by MatatoTesting and set `MATATO_BROWSER_DRIVER_DIR` and
`MATATO_BROWSER_CHROMIUM`. Browser replay requires Linux with unprivileged user
and network namespaces. With the new fixture URL:

```sh
matato-testing execute --id web-workflows --origin "$origin" --verbose
```

`--all` runs HTTP and WebSocket scenarios, not interactive browser scenarios.
Each run replaces `.matato-testing/results/latest.json`. The HTTP suite covers
bot and conversation lifecycle, automation runs, webhook management, settings,
secrets, connections, shared browser admission, and request boundaries. The web
suite exercises the bot editor, category creation, and ownership of automations
and webhooks in a workspace with two bots. It checks that duplicate bot names,
invalid schedules, and blank webhook instructions leave saved records unchanged.
It also covers canceled deletion, one-time webhook secrets, browser panel controls,
workspace defaults, local theme and drafts, notification controls, and diagnostics. It sends no prompts
and leaves scheduled jobs paused.

MatatoTesting browser replay does not forward upstream WebSockets. The HTTP
suite checks the completion socket; `tests/server/api/events.test.ts` checks the
live conversation stream. The workspace Vitest scenarios cover the keyboard bot
switcher and composing bot mentions. Browser replay creates, replaces, and deletes
a synthetic secret through Settings. The HTTP suite checks secret and channel
credential lifecycle. `tests/server/api/webhooks.test.ts` checks authenticated
webhook delivery, duplicate delivery, and token revocation; MatatoTesting cannot
insert a captured token into a later request header. Real models, external
providers, and native OS credential stores are not part of this fixture.

### Run in the local container

From the repository root, select the running MatatoTesting DevPod. Use the
dedicated Linux container with no external network and no host bind mounts.

```sh
docker ps --filter label=dev.containers.id --format '{{.ID}}  {{.Names}}'
container='YOUR_CONTAINER_ID'
.matato-testing/prepareLocal.sh "$container"
matato-testing execute --all --local "$container"
matato-testing execute --id web-workflows --local "$container"
```

Replace `YOUR_CONTAINER_ID` with the selected ID. Prepare once per container and
repeat when `package-lock.json` changes. Preparation downloads locked dependencies
in a separate, temporary container built from the same image. Only the dependency
archive goes into the replay container. Each execution stages the current sources,
builds the UI offline, starts a fresh fixture, and stops it after replay.
The runner copies the latest result to `.matato-testing/results/latest.json`.

## Architecture

`npm run architecture` runs `architecture.test.ts` against the real source and
`architectureFixtures.test.ts` against temporary projects. The fixture scenarios
prove that forbidden dependencies fail and valid wiring passes.

```text
UI -> shared contracts
API routes -> domain/channel services
server/runtime -> domain services + storage/Pi/channel adapters
adapters -> domain ports
```

Shared contracts and UI cannot import backend or Node/Electron modules, including
direct database, native-secret, and server-framework packages. Domains cannot
import adapters, entrypoints, UI, or filesystem/process/network/database/native-secret
implementations. Pure helpers such as `node:crypto`, Ajv, and Cron remain allowed.
Storage, Pi, and channel adapters cannot import entrypoints or UI. API routes
cannot import storage, Pi, or filesystem/database/native-secret implementations directly.

Cross-domain imports use the target domain's root `index.ts`, including types.
Other consumers also use that public entry for runtime imports. Non-domain
consumers may import type-only domain contracts; this preserves current adapter
and route imports. Explicit
type-only dependencies do not form runtime cycles; runtime file cycles fail.

The scanner uses the TypeScript compiler already pinned for `tsarch`. It reads
TS/TSX source, resolves aliases and `.js` specifiers to source, and checks imports,
re-exports, import types, and literal dynamic imports/`require`. Missing local
modules and empty source projects fail. Computed module names are not resolved.
External implementation patterns must be updated when infrastructure dependencies
change. These module checks do not prove call-level isolation or provide a sandbox.

## Scheduler, sessions, and ingress

Automation scenarios use real cron events and scheduler refreshes. Read-only
provenance identifies automation runs because the public catalog omits `source`.
Session scenarios use real turns for read state, queue controls, and paged history.
Security scenarios use real HTTP and WebSocket handshakes, with a fake OS keyring
endpoint only when testing secrets. Controlled native-store failures check safe
errors, unchanged values, and no fallback. Credential lifecycle tests use the real
Pi runtime and HTTP server with a test native-store endpoint; denied requests must
perform no native read. Webhook scenarios inspect SQLite hashes and check that
plaintext capabilities never enter database files. Webhook helpers reuse the
shared Pi runner for owner-scoped management. Database-upgrade tests remain excluded.

## Channels

Use `test` from `support/channels/fixtures.ts` with `{ channelBed: bed, expect }`.
The channel bed adds local Telegram HTTP and Discord HTTP/WebSocket simulators to
the same CLI bed. The production adapters, workers, services, SQLite, and transcript
code stay real. A child-only preload redirects external provider transports and
replaces the OS credential endpoint with an isolated, file-backed test store.
Unsimulated HTTP, HTTPS, DNS, and gateway traffic is blocked.

`connectIntegration` configures connections through HTTP and accepts token/sender
overrides. `telegramUpdate` and `discordMessage` create provider payloads with
defaults and overrides. `receiveMessage` sends a direct-message event after the
gateway authenticates. `outgoingMessages` reads requests seen by the simulator.
Use `provider.replyOnce` for rate limits, failed sends, and malformed receipts.
Use production timers and bounded polling, not fixed sleeps or manual worker ticks.
`provider.holdNext` controls an actual pending HTTP send. Gateway controls expose
transport loss, requested reconnects, dropped heartbeat ACKs, and terminal close codes.

Channels are text-only. Telegram captions remain text messages; attachments are ignored.

Channel cases can run concurrently because each bed owns its storage and simulator.
Always use the test context's `expect` in concurrent tests, not global `expect`.
Place provider scenarios in `tests/channel/telegram/` or `tests/channel/discord/`,
delivery scenarios in `tests/channel/delivery/`, and HTTP contracts in `tests/server/api/`.

## Pi extension tests

Run these separately from the root Vitest suite:

```sh
(cd pi-package && npm ci --ignore-scripts)
(cd pi-package && npm run check && npm test)
```

`pi-package/tests/extensions.test.ts` loads all eight actual extensions through
the installed Pi SDK, using isolated discovery directories. It checks registered
tools, including native browser tools, without starting a browser. Memory mutations
run through SDK-registered tools. `bridgeTools.test.ts` executes registered tools
against loopback HTTP servers. It checks routes, authentication, validation,
redaction, redirects, and cancellation without retrying uncertain work. Timeout
cases inject cancellation at the configured deadline boundary, not elapsed time.
`memoryConcurrency.test.ts` checks independent workers, stale edits, creation
races, real `flock` blocking/cancellation, and path security. These concurrency
cases require Linux `flock` and `/proc`. No test uses model-driven tool selection.
`pdf.test.ts` exercises registered PDF tools on Linux with LibPDF. It verifies
preservation of originals, form filling, encryption, and bounded text extraction.

DOM snapshots do not check CSS layout; behavior tests do not replace real-browser
checks. The suite is not a replacement for all deleted coverage. Exhaustive tool
schema matrices, messaging limits, adversarial process-tree failures, and
desktop/operations remain outside this scope. Live providers and real OS keyrings
remain unverified. Database-upgrade tests remain excluded.
Production code and package scripts remain unchanged.
