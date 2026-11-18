# Embedded browser verification

## Delivery status

Draft feature. The reference-host browser flows pass, but the full root test suite
has not completed. Do not treat this as a release or whole-project green result.
The spike commit and its evidence remain unchanged. README remains unchanged.

## Completed checks

| Check | Result |
| --- | --- |
| Root `npm run check` | Passed: typecheck, lint, format, architecture (11 tests) |
| Focused browser/domain/runtime/API/UI suite | 170 passed before the final focus-only UI corrections |
| Final complete UI suite | 154 passed across 29 files, including the final focus corrections |
| Final build | Passed; existing Vite large-chunk warning |
| Actual Brave and Electron acceptance | 2 passed; fresh isolated storage and profiles |
| Pi-package check and tests | Passed; 64 tests |
| Full root `npm test` | Two 300-second timeouts; no final summary; cause unknown |
| `matis check -f .` | Not run successfully: executable unavailable |
| Browser-testing skill runner | Blocked: `bun` unavailable |

The external verification runner initially retained adopted zombie children. This
caused two sandbox reaping assertions to fail. Correcting that runner made the
unchanged 11 sandbox tests pass. The corrected full root run still timed out.
The focused pass does not explain or replace that incomplete full-suite result.

## Actual application acceptance

The backend, SQLite, browser owner, gateway, scoped MCP, viewer WebSocket, and UI
were real. Pi turns were deterministic mocks. A test-only network boundary mapped
a synthetic public address to the owned HTTP fixture. It is not production DNS/TLS
or real-provider evidence.

Both Brave and the actual Electron owner completed Watching, takeover, disposable
sign-in, explicit return, and a next-turn authenticated snapshot. Assertions proved
one sign-in, retained account URL and cookie marker, preserved unsent chat draft,
and absence of manual credentials from Pi records. Brave also completed JavaScript
dialog acceptance, returned control, and obtained `Confirmed` in the next snapshot.

At 390 × 844, visible application buttons passed icon-only, accessible-name, and
44 × 44 minimum-target assertions. Return to chat restored the composer. Electron's
owned Linux renderer passed Seccomp, NoNewPrivs, capability, nested PID namespace,
and sandbox-argument assertions; main-world `require` and `process` were absent.
No TLS or sandbox-disable flag was used.

Five actual PNGs were opened and inspected: `privateWebLightWatch.png`,
`privateWebDarkControl.png`, `privateWebDialog.png`, `privateWebMobile.png`, and
`electronControl.png`. They were shown in the implementation handoff. External
artifacts include their hashes, successful traces, command logs, and cleanup records.
No production recording feature or screenshot history was added.

The final UI correction moved focus into automatic foreground fullscreen Browser,
ignored discovery received while hidden, and handled local Shift+Escape before
page-input guards. Focused DOM/socket tests cover these cases; the final actual
application flows and all UI tests also pass. The ordinary-extension design review
confirmed reuse of current shared tokens/components. Existing design-document
palette/font drift was reported, not repaired or made authoritative.

## Small measurement, not a capacity benchmark

One isolated, idle Watching fixture was sampled before checks loaded the host.
The first decoded frame arrived 17.9 ms after the client received Watching: one
observation, not launch latency or a percentile. Six capture-to-WebSocket-receipt
samples were 1, 80, 2, 96, 1, and 97 ms. These exclude screenshot production and
image decode. Both clocks were on this host.

Across a measured 2.999 seconds, the owned browser tree used about 2% of one logical
CPU; backend/Pi/helpers used about 1%. End PSS sums were 402,040 KiB and 254,924 KiB.
PSS was readable for every sampled process. The outer Brave client and fixture
server were excluded. These sequential process snapshots establish neither whole
application memory nor moving-page FPS, p95, two-browser capacity, or repeatability.

## Remaining limits

Resolve the root-suite timeout and provision the required browser dependencies in
CI before promoting this draft. The existing CI workflow does not provision the
reference Chromium/Bubblewrap/socat setup. The application does not bundle or
install those dependencies; see `embeddedBrowser.md` for the checked Linux target.

AppImage, installed-app execution, other platforms, real accounts/providers,
capacity-two performance, and exhaustive accessibility/security remain unverified.
End-runtime recovery has scoped API/UI tests but was not a separate actual-app
acceptance flow. The browser is not a sandbox for existing host-shell capabilities.
Authenticated state remains available to the bot after explicit return.

Verification cleanup checked exact owned PID/starttime identities. No owned process
remained from the final runs. Timeout cleanup did not remove unconfirmed storage or
use global/name-based kills. No installed app, live database, personal browser,
account, secret, other worktree, deployment, or release was used.
