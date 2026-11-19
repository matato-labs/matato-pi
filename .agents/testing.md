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

## Architecture

`npm run architecture` runs `architecture.test.ts` against the real source and
`architectureFixtures.test.ts` against temporary projects. The fixture scenarios
prove that forbidden dependencies fail and valid wiring passes.

```text
UI -> shared contracts
API routes -> domain/channel services
server/runtime -> domain services + storage/Pi/channel/browser adapters
adapters -> domain ports
```

Shared contracts and UI cannot import backend or Node/Electron modules, including
direct database, native-secret, and server-framework packages. Domains cannot
import adapters, entrypoints, UI, or filesystem/process/network/database/native-secret
implementations. Pure helpers such as `node:crypto`, Ajv, and Cron remain allowed.
Storage, Pi, channel, and browser adapters cannot import entrypoints or UI. API routes
cannot import storage, Pi, browser, or filesystem/database/native-secret implementations directly.
Playwright, Playwright Core, and MCP are external implementation dependencies; shared,
UI, domain, and API route imports of these packages fail the architecture checks.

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

`pi-package/tests/extensions.test.ts` loads all seven actual extensions through
the installed Pi SDK, using isolated discovery directories. It checks registered
tools and browser MCP configuration without starting a browser. Memory mutations
run through SDK-registered tools. `bridgeTools.test.ts` executes registered tools
against loopback HTTP servers. It checks routes, authentication, validation,
redaction, redirects, and cancellation without retrying uncertain work. Timeout
cases inject cancellation at the configured deadline boundary, not elapsed time.
`memoryConcurrency.test.ts` checks independent workers, stale edits, creation
races, real `flock` blocking/cancellation, and path security. These concurrency
cases require Linux `flock` and `/proc`. No test uses model-driven tool selection.

DOM snapshots do not check CSS layout; behavior tests do not replace real-browser
checks. The suite is not a replacement for all deleted coverage. Exhaustive tool
schema matrices, messaging limits, adversarial process-tree failures, and
desktop/operations remain outside this scope. Live providers and real OS keyrings
remain unverified. Database-upgrade tests remain excluded.

## Browser safety fixtures

Run `npm test -- --project sandbox` for tests that need the reference host.
CI runs this project in a pinned Arch Linux container; `npm test` still runs
all projects locally.

`tests/browser/` exercises the real gateway policy and transport, restricted MCP,
and the namespace launcher. Chromium cases require the reference Linux prerequisites
in `docs/embeddedBrowser.md`; missing prerequisites are not a passing security proof.
All profiles, sockets, listeners, and databases are disposable. Network-boundary
fixtures map approved synthetic public addresses to owned listeners; the production
gateway entrypoint exposes no override. Keep actual DNS/TLS egress evidence separate
from those deterministic fixtures. Never point fixtures at the installed app, live
data, a personal browser, real credentials, or a purchase.

`tests/domain/browser/` covers admission, generation, and control races without
Playwright or process imports. The independent integrated security tests must pass
before exposing a viewer. Passing adapter tests does not establish Electron/private-web
UI acceptance or performance targets.

The isolated app flows run separately:

```sh
npm run build
npm run test:electron -- embeddedBrowser.test.ts
```

These flows require the reference Linux browser prerequisites and existing Brave
for the private-web client. They use the actual desktop owner, a disposable CLI bed,
Pi mock, temporary HOME/XDG directories, and an owned HTTP fixture. A test-only
network boundary maps synthetic public destinations to that fixture; it is never
shipped. Electron sandbox assertions use the owned renderer's Linux `/proc` status;
Electron's `ProcessMetric.sandboxed` is not available on Linux. Set
`MATATO_BROWSER_EVIDENCE_DIR` to retain explicit synthetic PNG captures. Public DNS/TLS
egress and packaged AppImage compatibility require separate evidence.
