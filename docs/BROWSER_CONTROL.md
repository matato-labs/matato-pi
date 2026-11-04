# Browser control

Matato Pi workers register the bundled Playwright MCP server through Pi 1.2.0's built-in MCP support. No project-local MCP configuration is needed. Install Node.js 22+ and Google Chrome on the **Matato Pi host**, or set `MATATO_PI_BROWSER_EXECUTABLE` to an absolute Chromium executable path before starting Matato Pi, for example `/usr/bin/brave`. The host must have a graphical desktop available to the app (`DISPLAY`/Wayland on Linux). No browser binary is downloaded by the build.

Ask a bot to search using a search-engine website, navigate a URL, inspect the page, fill a form, click a button, or press a key. Browser tools are discoverable through Pi's tool search. The first browser action opens a visible, dedicated window on the host. The remote web UI does not open or control a browser on the remote user's computer.

Each RPC worker owns its MCP process and a unique temporary browser profile in a private host directory (mode `0700` on Unix). Concurrent workers do not share cookies or tabs. The operator can watch and sign in directly in this dedicated window. Sign-ins are temporary: closing the browser or stopping/reopening the worker loses them. This is worker scope, not permanent bot or conversation storage. No personal browser profile is copied or attached. CDP endpoints and profile paths are not model parameters; ambient `PLAYWRIGHT_MCP_*` settings are cleared for this server. A trusted operator can override Pi extension servers through Pi's normal MCP configuration; do not override `matato-pi-browser` if you need these ownership guarantees.

Pi closes the MCP server on session shutdown. On Unix, Matato Pi gives each worker a unique inherited process-ownership marker. It uses `ps` to find and stop owned processes before releasing the worker. MCP inherits the marker in its environment. Chromium can clear its environment, so its dedicated profile path also contains the marker. Cleanup checks both, including detached processes and browsers launched during shutdown, even after their parent exits. This is lifecycle tracking, not a security boundary against an agent that deliberately changes its environment. Windows retains its existing `taskkill /T` cleanup. Killing the host process outside Matato Pi can bypass orderly cleanup. The extension attempts to remove temporary files on session shutdown. Chromium can still write during shutdown, so Matato Pi performs final removal after confirming process termination, including forced worker stops. Loading the tools package outside Matato Pi does not provide that final host cleanup. Abrupt host termination outside Matato Pi can leave temporary profiles (including sign-in data), screenshots, or Chromium crash artifacts in the host's temporary directory. They are never reused by another worker; remove these private directories when no worker uses them. Automatically named output is limited to 50 MiB per worker by Playwright MCP. Explicit output paths use MCP's workspace file rules. This integration is not an OS security sandbox.

Use snapshots and fresh element references before acting. Browser content is untrusted. A cancelled action can already have submitted a form or changed a game; inspect state before deciding what to do next, and do not automatically retry mutations. Manual input can race with agent input: pause/stop the bot before interacting. This is not automatic safe takeover or fast real-time game control.

The model can receive screenshots, but Matato Pi's current transcript view displays text tool traces, not screenshot images. Turn-based games and ordinary application testing are suitable; sites can still block automation or require manual sign-in/CAPTCHA. Browser actions have the same host authority as other agent tools, not a new per-action approval system. Keep Electron sandbox and preload restrictions unchanged.

## Verification

Run the package checks and tests in `pi-package/`. From the root, build with `npm run build`, then run the opt-in headed integration check:

```sh
cd pi-package
MATATO_PI_BROWSER_EXECUTABLE=/usr/bin/brave npm run test:browser
cd ..
MATATO_PI_BROWSER_EXECUTABLE=/usr/bin/brave npx vitest run tests/browserStop.test.ts
```

The check requires Unix `ps` and loads the production package with Pi's actual MCP runtime. It uses a local turn-based fixture and checks navigation, snapshots, fill, click, keyboard, cookie isolation, cancellation, and shutdown. It never connects to an existing browser.
