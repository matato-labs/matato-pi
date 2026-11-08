# Matato Pi

A local Pi agent workspace for Electron and the web. Both entry points share the same TypeScript backend, UI, SQLite data, agent conversations, automations, bot messaging, and Discord/Telegram integrations.

## Install and run

Install the Pi CLI and configure its provider credentials first. Download the package for your OS and architecture from [GitHub Releases](https://github.com/LeonFelipeCordero/matato-pi/releases). The package includes the app runtime; Node.js is only required when building from source.

On Debian/Ubuntu, install the downloaded `.deb` with `sudo apt install ./<package>.deb`, then run:

```sh
matato-pi           # Open the desktop app
matato-pi backend   # Start only the backend at http://127.0.0.1:4000
matato-pi --help    # Show CLI usage
```

For a ZIP, extract and keep the full app folder. On Linux, use `./resources/launcher.sh` in that folder instead of `matato-pi`. On macOS, use `"./Matato Pi.app/Contents/Resources/launcher.sh"`. Open the desktop app from your OS app launcher, or use the launcher without arguments. Stop a foreground backend with `Ctrl+C`.

## Start the backend at login

On Linux and macOS, explicitly install a per-user background service. Use the same executable you normally run: `matato-pi`, `matatoPi` for a mise installation that exposes that name, or the ZIP launcher path above.

```sh
matato-pi backend service install
matato-pi backend service status
matato-pi backend service uninstall
```

Installation starts the backend immediately and at each login. Linux uses a systemd user service; macOS uses a launchd LaunchAgent. Both restart the backend after a failure. No service is enabled by package installation alone. Windows service management is not supported.

Stop any foreground backend or desktop instance before installing the service. While the service runs, use the web UI instead of starting another instance against the same data directory. Uninstall stops the service without deleting application data.

Services do not load your shell configuration. Installation saves the current `PORT`, `MATATO_PI_EXTERNAL_ORIGIN`, `MATATO_PI_SECRETS_KEY` (if set), and `PATH`. For a private HTTPS proxy, set the exact browser origin, including a non-default public port:

```sh
PORT=4000 MATATO_PI_EXTERNAL_ORIGIN=https://your-host.ts.net matato-pi backend service install
```

This example allows HTTPS on public port 443 while the backend listens on loopback port 4000. Configure the proxy separately. Service commands do not accept `--tailscale`; set `MATATO_PI_EXTERNAL_ORIGIN` explicitly. Keep the API private.

Configuration files are private (mode `0600`): `~/.config/systemd/user/matato-pi-backend.service` on Linux and `~/Library/LaunchAgents/com.matato-pi.backend.plist` on macOS. They can contain the saved secrets key. Do not share them. Install from a shell where the Pi CLI and its credentials already work.

The service pins the runtime and CLI paths from the installation command. Keep the app folder in place. Before a mise upgrade or moving the app, uninstall the service; reinstall afterward from the new version. Also uninstall and reinstall to change saved environment values. If installation fails after creating the configuration, fix the reported service-manager issue and uninstall before retrying.

These are login services, not system-wide boot services. On Linux, running after logout or before login requires separately enabling user lingering. On macOS, starting before login requires a separately configured system LaunchDaemon and administrator permission.

## MCP configuration for Matato bots

To add an MCP server only for Matato bots, register it in Matato's workspace:

```sh
cd ~/.config/matato-pi/workspace
# Replace the example URL with your server's actual MCP endpoint.
pi mcp add --local t3-code --url http://127.0.0.1:1234/mcp
pi mcp list
```

Run as Matato's OS user, then restart the bot sessions. For development, use `~/.config/matato-pi-dev/workspace`; for a custom data directory, use `<data-directory>/workspace`.

`--local` writes `.pi/mcp.json` in that workspace. Bots still load global configuration from `~/.pi/agent/`. If you already added this server globally, remove it with `pi mcp remove t3-code` first.

## Run from source

Use Node.js 24 or newer and an installed Pi CLI:

```sh
npm ci
npm run build
npm run backend   # Backend only; open http://127.0.0.1:4000
# Or, instead:
npm run desktop   # Electron
```

Do not run desktop and web against the same data directory simultaneously. The API has no user login and must remain private.

- [Run, configure, create the database, and recover](docs/desktopRunbook.md)
- [Development checks and safety rules](AGENTS.md)
- [Rename deployment and existing data](docs/renameMigration.md)

Start with a fresh data directory. `npm run db:migrate` optionally initializes the application database before startup; it creates the initial schema or validates an existing one, without importing data or applying upgrades. Incompatible schemas are rejected, never automatically wiped. The shared Pi tool package remains in `pi-package/`.
