# Embedded browser security and operation

This feature uses the current TypeScript backend and the shared React interface.
It does not use an iframe, Electron webview, personal browser, cloud browser, or
persistent cookie store. The earlier experiments and their failed takeover proof
remain in `docs/embeddedBrowserSpike.md`.

## Linux prerequisites

The initial adapter supports the tested non-root Linux reference environment:
Chromium 155 at `/usr/bin/chromium`, Bubblewrap at `/usr/bin/bwrap`, socat at
`/usr/bin/socat`, unprivileged user/network namespaces, nested Chromium namespaces,
and the merged-`/usr` layout checked by the launcher. System fonts, CA roots in
`/etc/ssl/certs` and `/etc/ca-certificates/extracted`, and `/proc` are required.
The application does not install these prerequisites. Its AppImage does not make
them available automatically. Other distributions, containers, AppArmor policies,
aarch64, macOS, and Windows are not established by the reference-host tests.

The launcher checks the actual Chromium version and sandbox status. A failed
check is unsupported. It never retries with the Chromium sandbox disabled, shared
host networking, ignored TLS errors, or a personal browser profile. Playwright
`1.65.0-alpha-2026-10-30` and MCP `0.0.84` are explicit production dependencies.
The Pi extension no longer launches or ships its own automation browser.

## Boundaries

```text
Pi extension -> redirect-denying stdio relay -> authenticated scoped MCP route
                                                   |
                                           browser domain service
                                                   |
                                   managed Playwright context / CDP pipes
                                                   |
                       Chromium sandbox inside private Linux namespaces
                                                   |
                                   namespace-local TCP-to-Unix relay
                                                   |
                           mode-600 session-owned Unix egress gateway
                                                   |
                              fresh DNS -> validated numeric-IP connect
```

The empty network namespace is the direct-network boundary. Browser proxy flags,
Host/Origin checks, tool discovery, and Playwright routes are not that boundary.
The gateway validates every upstream connection. It rejects mixed public/private
DNS answers, non-public and mapped/transition addresses, metadata destinations,
host interfaces, and configured Matato ingress names and addresses. Connections
use the validated numeric address, not a second hostname lookup. Observed ingress
addresses remain denied after DNS rotates; more than 256 retained addresses closes
new upstream admission rather than evicting an old deny. HTTP uses port
80. Opaque CONNECT tunnels use port 443 and retain end-to-end TLS verification.
HTTP Upgrade is unsupported; encrypted WebSockets can use CONNECT. Redirects and
new subrequests require new validated connections. DNS failure and gateway failure
fail closed. The gateway bounds connection counts, headers, deadlines, idle time,
and lifetime, and streams with backpressure rather than collecting response bodies.

Configure the application's exact public ingress with `MATATO_PI_EXTERNAL_ORIGIN`.
Additional ingress names can be denied with `MATATO_PI_BROWSER_DENIED_HOSTS`
(comma-separated hosts, not URLs). This is a deployment safety requirement, not
public multi-user authentication. The existing private-access boundary remains.
Unclassified proxy headers disable browser admission rather than assuming an
unknown ingress is safe. Host administrators and the backend process remain
trusted. This is not a sandbox for the bot's existing host shell or filesystem
capabilities.

## Restricted automation and handoff

The broker allows navigation, explicit accessibility snapshots, in-memory viewport
screenshots, snapshot-ref clicks, text fill, a small press-and-release key set,
and tab listing/selection. It rejects unknown tools and unsafe inputs on execution,
not only in discovery. Arbitrary code, evaluation, locator expressions, file access,
held bot modifiers, and WebMCP tools are not admitted. Reads, screenshots, and tool
discovery use the same exclusive admission gate as mutations.

Take control closes admission before draining a supported active operation. A
confirmed MCP detach uses the public owner-only `browser_close` tool with the
backend-supplied context. This disposes MCP's passive observers without ending the
owned context. Closing the SDK transport alone is not a completed detach boundary.
Human input is admitted only after confirmed detach. Return releases input state,
clears public console/error buffers, reattaches MCP to the bot's target, refreshes
its snapshot, then reopens admission. No failed mutation is automatically retried.

A JavaScript dialog can block the completion of a human mouse/key operation.
Only these known human operations may wait behind a dialog; at most 16 are tracked.
The dialog decision completes them. Return and disconnect drain them before any
MCP refresh, with a five-second uncertainty deadline. This is not permission for
retained model automation. Uncooperative dialog loops can require session stop.

Live socket commands execute once in order, with a maximum of 16 waiting commands.
Hide/disconnect discards unstarted input. This queue is never restored on reconnect.
Every received CDP frame is acknowledged, including drops. Each capture keeps only
the latest pending image. A viewer retains at most 32 small sent-frame metadata
records for ACK validation, not an image history. Input must match its latest
acknowledged displayed frame, not a newer image that is still in transit.

MCP has no supported no-log configuration. The adapter denies artifact writes with
an empty, owned read-only directory, disables automatic snapshots, and captures
explicit screenshots without a file path. Explicit snapshots return in memory.
The adapter detaches passive MCP observers during human control. Filesystem writes
are not used as a way to buffer private browser frames or human inputs.

An MCP modal, file chooser, download, crash, timeout, or failed operation can leave
its completion uncertain. Uncertainty keeps automation paused; it is not permission
to grant control or retry. Ending the affected runtime is the recovery path when
a safe boundary cannot be established. Supported dialogs raised during human
control are separate from this bot-operation limitation.

A webpage's own scripts and already-dispatched network requests can continue after
takeover. The guarantee concerns retained bot automation, not freezing the page or
rolling back a form submission. Disconnect releases held input but
does not return the browser to the bot. Explicit return is required. Viewer admission
expires after 30 seconds and is single-use. A human lease expires after two minutes
without accepted input; expiration releases pressed input and leaves the bot paused.
Shift+Escape returns keyboard focus from the page to Browser controls. Blur releases
tracked pressed input. End runtime uses an explicit confirmation and a server-checked
runtime generation/browser identity; stale confirmation cannot stop a newer runtime.
Dialog events and accepted human input refresh metadata without waiting for frames.
A modal can stop frames: its decision and held-input release keep lease/scope checks
but do not require fresh pixels. Ordinary page input still requires a fresh displayed
frame. Client age uses local monotonic receipt time; the backend separately checks
capture freshness. Unconfirmed cleanup stays uncertain and retains its retry handle.
The initial admission limit is two browsers, with serialized launches. A capacity
rejection starts no action; the UI explains how to free a runtime.

## Privacy and capability limits

Browser cookies and sign-ins last only for the live runtime generation. The existing
Pi bridge also has a turn generation that changes at each `agent_start`. Updating
that turn credential does not replace the browser. Process restart creates a new
browser runtime generation and revokes all old viewer/control scopes. Viewer
visibility owns capture, not the browser or bot lifetime. Browser pixels and human
input remain in memory and are not automatically recorded. Explicit synthetic test
screenshots are separate evidence, not a production recording feature.

The bot can use authenticated state after return. Residual DOM, form values,
network state, and cookies are not a secret vault. Navigate away from credential
forms before returning. Do not use real secrets, accounts, purchases, or external
commitments in feature tests.

Native passkeys, hardware keys, desktop SSO, CAPTCHA bypass, extensions, audio/video,
and IME are not promised. A streamed image is not a semantic accessibility tree.
Readable identity, status, URL, and accessible viewer controls do not provide full
screen-reader interaction with the remote page.

## Verification

Implementation checks, integrated application evidence, screenshots, measurements,
and remaining release blockers are recorded separately. Passing the old spike or
an adapter fixture alone is not full Electron/private-web feature acceptance.
