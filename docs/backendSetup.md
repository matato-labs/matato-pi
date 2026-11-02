# Install Pi Bot on a headless Linux server

The backend runs without Electron, X11, or Wayland. Agents, sessions, automations,
and channels run on the server. The laptop desktop app keeps its own local
backend and can switch to the remote server through its existing remote
connection settings.

## Install a distributed backend

Use Linux with systemd and an installed, authenticated Pi CLI. Run `pi --version`
as the same normal user that will run Pi Bot. The backend archive includes its
own Node.js runtime; you do not need Node.js or npm on the target server.

Download the archive for the server's architecture, its `.sha256` file, and
`installBackend.sh` from a Pi Bot release. Run these commands in the download
directory as your normal user, not root:

```sh
sha256sum -c pi-bot-VERSION-linux-x64.tar.gz.sha256
sh installBackend.sh ./pi-bot-VERSION-linux-x64.tar.gz
```

Use the `linux-arm64` archive on ARM64 machines. The installer prints the runtime
location and launcher path. If `~/.local/bin` is not on your PATH, use
`~/.local/bin/pi-bot` in the commands below.

Enable the backend at OS boot:

```sh
pi-bot install
pi-bot status
```

Installation creates `~/.config/systemd/user/pi-bot.service` and enables lingering
so the user service starts at boot and survives logout. If permission is needed,
run only this command with sudo, then retry `pi-bot install` as your normal user:

```sh
sudo loginctl enable-linger "$(id -un)"
```

Do not run two backends against the same data directory. Stop the previous
instance before installing. A data-directory lock prevents competing instances.
Use the same Linux user and storage mode when moving from an existing install.

## Configure private remote access

The backend listens only on `127.0.0.1:4000`. It has no user login. Never expose
it directly to the public internet.

Edit `~/.config/pi-bot/backend.env`:

```dotenv
NODE_ENV="PROD"
PORT="4000"
PI_BOT_EXTERNAL_ORIGIN="https://your-server.your-tailnet.ts.net"
```

Keep the existing `PI_BOT_SECRETS_KEY` line. A fresh installation generates this
key and stores the file with owner-only permissions. For an existing database,
Pi Bot does not invent a replacement key: supply the original key in this file.
Without a key, encrypted channel-secret storage remains unavailable. Back up the
key with your database. Never post it in chat or commit it to Git.

Configure your private HTTPS proxy to forward the exact configured origin to
`http://127.0.0.1:4000` and preserve its Host header. For example, after setting up
Tailscale on both machines and enabling HTTPS for the tailnet:

```sh
tailscale serve --bg http://127.0.0.1:4000
pi-bot restart
```

Use the HTTPS address printed by Tailscale as `PI_BOT_EXTERNAL_ORIGIN`. In the
laptop desktop app, add that same address as a remote connection. No public
port forwarding is needed. Keep access restricted through your tailnet policy.
Tailscale and its persistent Serve configuration must also run after reboot.

For temporary browser-only access, instead open an SSH tunnel from the laptop:

```sh
ssh -N -L 4000:127.0.0.1:4000 user@server
```

Open `http://127.0.0.1:4000` in the laptop browser. Laptop port 4000 must be free;
the local desktop backend must not already use it. Keep both sides on port 4000
because Pi Bot checks the Host header against its listener port.

## Commands and updates

```sh
pi-bot --help
pi-bot backend       # Foreground backend, no desktop or service installation
pi-bot install       # Install or repair boot startup; preserve configuration
pi-bot status        # Service state, lingering, configuration and log locations
pi-bot restart       # Interrupt active work and restart the service
pi-bot uninstall     # Stop service and remove startup; preserve data and runtime
journalctl --user -u pi-bot -f
```

To update, install the new archive, run `pi-bot install` to update the service's
runtime path, then run `pi-bot restart` when active work can be interrupted.
Re-running `install` does not restart an already running backend. The environment
file and key survive installation, repair, updates, and uninstall. Lingering is
not disabled on uninstall because other user services may need it.

The service records absolute Node.js and CLI paths and captures the installer's
PATH so it can find the Pi CLI. Re-run `pi-bot install` after moving the runtime
or changing the Pi CLI's location. Do not delete an old runtime while its service
is still running.

`pi-bot backend` uses the current shell environment, not `backend.env`, and
defaults `NODE_ENV` to `PROD`. The service reads `backend.env`. Production data
lives in `~/.config/pi-bot`; Pi conversation files live in `~/.pi/agent/sessions`.
A non-`PROD` `NODE_ENV` uses `~/.config/pi-bot-dev` and its `sessions` directory.
The existing `npm start` and desktop entry points keep their current defaults;
set `NODE_ENV=PROD` explicitly if they must use this production data directory.

Only Linux service management is supported. The standalone backend does not
provide the server-side graphical display required by bundled browser control.
A laptop connection does not move browser execution to the laptop.

## Build the distributable

On a Linux machine matching the target architecture, with Node.js 24 or newer:

```sh
npm ci
npm run check
npm test
npm run make:backend
```

The packaging script assembles a backend archive with a separate Node-compatible
native dependency tree. Do not copy Electron-rebuilt native modules into it.
The backend release workflow runs on `main` after merges. It validates the
application, calculates the next version with semantic-release, builds Linux x64
and ARM64 archives, then creates a version tag and GitHub Release with generated
notes, archives, checksums, and the installer. No npm package is published and no
server is updated automatically.

Every PR title requires a component scope: `type(component): description`, such
as `fix(cli): preserve the key`, `feat(backend): add setup`, or
`chore(api): update tooling`. Unscoped titles fail the check. Squash-merge with
the PR title as the commit title. `fix(component):` and `perf(component):` produce
patch releases, `feat(component):` produces a minor release, and
`feat(component)!:` or a `BREAKING CHANGE:` commit footer produces a major release.
Other types, such as `chore:` and `docs:`, do not release by default. A manual
workflow dispatch uses the same rules; it does not force a release.

If publication fails after creating its tag, do not delete the tag or create
another version. Dispatch **Backend release** from `main` with `recoverVersion`
set to that version, for example `1.2.3`. This checks out the existing tag,
verifies it still matches the remote tag, rebuilds both archives, and resumes
asset publication. It creates a missing GitHub Release as a draft, uploads the
assets, then publishes it. A normal retry with no new commits does not recover
an already-tagged release.

Git tags are the version source. The first release starts at `1.0.0` when no
previous release tag exists. Each release build receives the calculated version
before packaging; `package.json` on the source branch is not rewritten by a
release commit. Do not create version tags manually during normal releases.

In GitHub repository settings, require the **Conventional PR title** check on
`main`. Use squash merging and set the default squash commit title to **Pull
request title**, so a single-commit PR cannot replace a validated title with an
unprefixed commit message. The workflow makes invalid titles fail; branch
protection is what prevents merging a failed check.

## Startup failures and shutdown recovery

Read `journalctl --user -u pi-bot` and the data directory's `logs/` folder. A
failed startup can mean another instance owns the data directory, the UI build
is missing, the configured origin is invalid, or the native dependency does not
match the runtime.

If shutdown reports that worker termination is unconfirmed, do not start another
instance or reuse the data directory. Signal the existing process again to retry
cleanup and inspect its logs. Do not delete its ownership lock to bypass cleanup.
The service gives graceful shutdown up to 120 seconds before systemd terminates
remaining processes in its service group.

The dedicated `src/cli/` component handles commands and service setup. It delegates
backend startup to `src/server/`; it does not implement another backend. Build
and installation scripts live in `scripts/`. Desktop packaging stays separate.
