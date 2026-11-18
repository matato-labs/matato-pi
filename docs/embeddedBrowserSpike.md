# Embedded browser: bounded compatibility and security spike

## Decision: stop, not a feature release

The full embedded browser is **not implemented**. No viewer, control API, MCP broker,
domain service, or observation pilot is enabled. This commit adds executable
experiments and their findings only. Application behavior and dependency pins stay
unchanged. Passing an experiment below does not pass the feature acceptance gates.

The spike found a concrete takeover counterexample: the pinned MCP's default
`browser_run_code_unsafe` tool can retain automation after its response. Closing
admission and draining RPC responses does not drain that automation. The network
experiments prove useful Linux isolation primitives, but not a production egress
gateway or packaged browser. Stop before broad UI work, as required by the PRD.

This is not a claim that safe implementation is impossible on this host. A narrower
broker and a real egress gateway remain possible engineering work. They have not
passed the required security proof and must precede any exposed viewer/control API.

## Inputs and scope

Read the complete user PRD and Ada's technical plan from
`/home/leon/.config/matato-pi/workspace/embedded-browser/`. PRD source:
<https://app.notion.com/p/41ca9915a6aa81b29d77cd599ffacbc9>.
Re-read current source at `964670055493b7c2df88b63905d9d15285df6d18`, not the older
research baseline. `.agents/testing.md` is absent there; `tests/testing.md` is the
current test guide. The application is TypeScript/Fastify/React/Electron.

Inspected the browser extension and SDK tests, session/runtime generation and Pi
process ownership, bridge security and API composition, architecture tests, build
and Linux release packaging. Did not execute third-party research code or copy
research snippets. Nova Compass and Ada Forge were not listed as provider/model
choices by T3; verification delegates used this session's current Pi model.

Only these repository paths change:

- `docs/embeddedBrowserSpike.md`: decision, evidence, reproduction and limits.
- `docs/embeddedBrowserSpike/mcpCompatibility.mjs`: pinned-MCP browser experiment.
- `docs/embeddedBrowserSpike/namespaceProbe.mjs`: sandbox/private-network experiment.
- `docs/embeddedBrowserSpike/gatewayProbe.mjs`: fixture-only Unix-socket gateway.

The experiments use owned temporary profiles and synthetic local pages only.
No application database, personal profile, account, password, purchase, installed
application, host networking configuration, or live app restart is involved.
No new dependency or migration is needed for a stopped spike.

## MCP compatibility and the failed takeover proof

The experiment resolves dependencies explicitly from `pi-package/package.json`.
It asserts MCP `0.0.84` and its Playwright `1.65.0-alpha-2026-10-30`; it never uses
root development MCP `0.0.85`. Chromium is the existing system executable,
`/usr/bin/chromium`, version `155.0.8059.84`. This does not prove a packaged/pinned
Chromium distribution.

`@playwright/mcp/index.d.ts` publicly exports
`createConnection(config, contextGetter)`. The experiment supplies the managed
Playwright context through that callback and implements the public MCP Transport
contract. It does not import an internal MCP backend or invent a pause API.

Observed with two separate persistent contexts and fresh temporary profiles:

- MCP navigation and backend CDP inspect the same fixture marker, page and target.
- Distinct cookies and markers remain isolated between the two contexts.
- `chrome://sandbox` reports Namespace, PID/network namespaces and Seccomp-BPF,
  and says the browser is adequately sandboxed. No sandbox-disabling flags.
- Backend CDP captures an initial JPEG in memory and receives/ACKs a screencast
  frame. All frames received in this short experiment are acknowledged.
- A fixed 1280 × 720 viewport at device scale 1 maps a panel coordinate through
  a 0.5 scale and nonzero offsets to the intended browser button.
- A popup has a distinct CDP target and appears in MCP tab listings.
- Closing admission rejects every one of the 25 advertised tools, including
  snapshots and screenshots, plus `tools/list`. A held navigation prevents the
  takeover promise from resolving until its fixture response completes.
- Connection/context close completes, no process command retains the owned
  profile path, the listener closes, and temporary profiles are removed.

The last test deliberately demonstrates the unsafe boundary:

```text
MCP unsafe tool -> start detached fetch of a held, owned fixture
               -> return successful tool response
broker         -> close admission -> drain responses -> report drained
fixture        -> release held fetch
detached code  -> mutate the browser DOM despite the closed gate
```

The test checks that the mutation is absent after drain, releases the fixture,
and then observes the mutation. It uses no timing guess or sensitive page.
Thus transport admission is viable, but response completion alone is **not** a
safe handoff for the default tool set. The default `core` capability includes
`browser_run_code_unsafe`, documented by MCP itself as RCE-equivalent.

A production broker must reject unsafe/background-capable automation before
execution and omit those tools from discovery. A tool-name filter alone does not
establish that the remaining tools, cancellation, reconnect and process-lifetime
paths are safe. Prove that restricted surface, including server-side rejection
of direct calls, before granting a human lease. Never retry uncertain mutations.
The prototype gate is not installed in `pi-package/extensions/browser.ts`.

## Egress boundary: demonstrated primitives, incomplete release gate

The independent isolation experiment runs Chromium inside unprivileged Bubblewrap
user/network/PID/IPC/mount namespaces. It mounts selected system files and owned
fixtures only, not the host home, host `/run`, or arbitrary host sockets. Profiles
live in private tmpfs. Browser-owner CDP uses pipes, not a browser-reachable TCP
listener. Chromium retains its own nested sandbox. No system packages, privileged
network changes, insecure TLS, or Electron restriction changes were used.

Sandbox diagnostics and owned-process `/proc` diagnostics confirm the nested
namespaces and seccomp. The private network has loopback only and no route to
IPv4/IPv6 metadata addresses. Metadata checks query routes; they do not contact a
metadata service. IPv4/IPv6 loopback navigation, a hostname mapped to loopback,
redirects, fetch, image subrequests and WebSockets cannot reach the owned host
listener. Host fixture requests after a successful baseline: **zero**.

A second experiment relays a namespace-local HTTP proxy through one mode-600
Unix socket. Its outside-namespace gateway serves fixed `fixture.invalid` HTML;
it performs **no upstream DNS or network dialing**. The browser displays the
fixture marker while host navigation, redirects, requests and WebSocket CONNECT
attempts remain denied. Host fixture requests after baseline: **zero**.

```text
Chromium sandbox, inside private namespaces
          | namespace-local relay
          | one owned Unix socket
trusted egress gateway -> resolve, validate, pin destination -> public network

backend browser owner <-> CDP pipes
```

The kernel namespace closes direct egress; proxy settings or Playwright request
routes alone do not. A useful production gateway still needs strict HTTP/CONNECT
parsing, fresh DNS checks, complete IPv4/IPv6 classification, exact numeric-IP
connection pinning, deny rules for host interfaces and public Matato ingress,
redirect/subrequest/WebSocket tests, DNS-rebinding tests, bounds and cleanup.
TLS must remain end-to-end through CONNECT. Namespace bypass or gateway failure
must leave Chromium offline. The fixture gateway is not that implementation.

Dynamic DNS changes, public HTTPS browsing, service workers, WebRTC and QUIC
adversarial cases are **not proved** by these local experiments. Do not describe
this result as passing the requested production egress acceptance gate.

## Packaging findings

`scripts/build.mjs` resolves/copies root MCP `0.0.85`, but emits a package manifest
claiming `0.0.84`. The source Pi package also pins `0.0.84`. A backend-browser
implementation must align the actual shipped dependencies and declare its runtime
Playwright/MCP dependency explicitly; this spike does not change runtime pins.

The build copies MCP/Playwright JavaScript, not a provisioned Chromium executable,
namespace launcher, relay or gateway. Forge adds the launcher script as its extra
resource. Linux release packaging has no privileged setup phase. Installed
`bwrap`, `socat`, Chromium and enabled user namespaces made this host experiment
possible, not an AppImage guarantee. A supported release needs explicit executable
provisioning/prerequisites and a fail-closed unsupported state. Never fall back to
`--no-sandbox` or unrestricted host networking. Other distributions, aarch64,
containers/LSMs and packaged AppImage/Electron execution remain unverified.

## Reproduce safely

Run from the repository root. These are opt-in diagnostic fixtures, not production
entrypoints or automatically enabled feature tests. Requirements: Linux, existing
`/usr/bin/chromium`, Bubblewrap, socat, Python 3, curl, iproute2 and Node. Do not
install system packages or change kernel/network policy to make them run.

```sh
npm ci
(cd pi-package && npm ci --ignore-scripts)
node docs/embeddedBrowserSpike/mcpCompatibility.mjs

spike=$(mktemp -d /tmp/matato-browser-egress-XXXXXXXX)
# Run sequentially: gatewayProbe reads namespaceProbe's expanded argv.
timeout --signal=TERM --kill-after=3 60 \
  /usr/bin/node docs/embeddedBrowserSpike/namespaceProbe.mjs "$spike" \
  > "$spike/probe.jsonl"
timeout --signal=TERM --kill-after=3 30 \
  /usr/bin/node docs/embeddedBrowserSpike/gatewayProbe.mjs "$spike" \
  > "$spike/gateway.jsonl"
# Inspect logs, exit statuses and remainingOwnedPids before deleting this owned path.
rm -r -- "$spike"
```

The namespace scripts use Arch filesystem paths from this reference host. They
are compatibility experiments, not a portable launcher. A prerequisite/launch
failure is a failed or unsupported experiment, never a successful security proof.
Do not run them against live services. They never need a Matato database.

## Checks, measurements and evidence

Reference: Linux x86_64 `7.2.15-1-omarchy`, Intel i7-7700K at 4.20 GHz,
8 logical CPUs, system Chromium 155, local loopback fixtures. Parent Node was
`v26.13.1`; the isolation delegate used system Node `v26.12.0`.
One parent MCP experiment took 6.201 seconds wall, 1.782 seconds user CPU and
0.381 seconds system CPU for the whole command, including launch/test/cleanup.
This is not viewer latency, throughput, aggregate browser RAM, or host capacity.
The independent current-file repeat measured one first-frame ACK at 14.915 ms.
That is not a p95, ongoing update latency or sustained FPS measurement. Aggregate
browser RAM and host capacity were not measured. No production performance/capacity
claim is supported.

`npm ci`, root `npm run check` (including 11 architecture tests), Pi-package
`npm ci --ignore-scripts`, `npm run check` and all 61 Pi-package tests passed.
A separate root `npm test -- --project ui` run passed all 138 tests in 27 files.
Root `npm test` reported failures in the existing message-date and active-bot
removal scenarios before the command reached its 240-second deadline. The full
suite did not complete and is not reported as passing. Both exact failing scenarios
passed independently on verification: message dates (1 passed, 10 skipped) and
active-bot deletion (1 passed, 3 skipped). The original failure log has no assertion
details; the cause remains unknown. The full suite was not rerun. `matis` is not
installed (`matis check -f .` returned command-not-found).

The independent verifier reran all three current spike fixtures successfully,
including cleanup. Its report is `verification-20261118-yxR7JZhU-report.md` in the
evidence directory below. All 3 experiments exited 0; this confirms the unsafe
counterexample and namespace/fixture-gateway behavior, not production safety.
No existing tests were removed or changed. The new fixtures exercise distinct
browser compatibility/security risks absent from the SDK registration tests.

Sanitized local evidence lives under
`/home/leon/.config/matato-pi/workspace/embedded-browser/implementation/`:
`mcp-compatibility.log`, `mcp-resource.log`, and files with prefixes
`security-20261118-bEdISgKp-` and `verification-`. The security report there
contains expanded commands, raw diagnostics, results and process cleanup records.
The committed handwritten fixtures make the key results reproducible without
executing the research checkouts.

No frontend changed, so Brave UI smoke and Electron/private-web takeover smoke
were not run. There is no new user flow to test. Admission scopes, leases,
generation revocation, viewer backpressure, reconnect/input replay, dialogs,
mobile layout, draft preservation and authenticated login are not implemented or
validated. Do not infer any of them from these experiments.

Any later implementation must disclose that authenticated browser state and
residual DOM can remain available to the bot after return. It must not promise
native passkeys, hardware keys, desktop SSO, CAPTCHA bypass, IME support or a
semantic accessibility tree for pixels. No real secrets were used here.
