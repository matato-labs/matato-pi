# Matato Pi

<p align="center">
  <img src="docs/mascot.png" width="144" alt="Matato Pi mascot" />
</p>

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
