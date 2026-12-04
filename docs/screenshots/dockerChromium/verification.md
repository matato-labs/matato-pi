# Chromium in Docker: verification

A real Pi CLI loaded Matato's browser extension. A deterministic test provider issued `browser_navigate`; the tool opened `https://example.com/` in a sandboxed container. The restricted browser tool returned the page title and accessibility snapshot. The installed Electron client, in a separate process, displayed a live 720 × 1280 tab frame. [Desktop showing the server-rendered page](desktop.png).

A separate offline check opened a synthetic form in Chromium, sent pointer and text input through the viewer driver and read that exact text through the bot's browser tool. [Captured frame from the same tab](sameTab.png). Two concurrent sessions used different workers. A reused worker started with a blank tab. The browser could not reach a private test web service by default. It had no host profile mount, published port, or network interface other than loopback. `chrome://sandbox` reported namespace and seccomp isolation.

The Docker regression also simulates a stalled Playwright page request while the worker is connected. With the other worker occupied, startup reports a connection failure, confirms cleanup and reuses the released worker for the form check. The same test timed out before the initialization deadlines were added.

With two live sessions, stopping the Compose project stopped the server first, confirmed cleanup and produced exit code 0 without OOM or forced termination. A separate abrupt-backend-loss test found no remaining Chromium processes or temporary profiles in either worker. These checks used disposable Linux Docker projects. They do not test hardware acceleration, native browser windows, IPv6-only sites, or the user's personal browser profile.
