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

## MCP configuration for Matato bots

Matato bots use Pi's global configuration in `~/.pi/agent/`, including settings, skills, extensions, and `mcp.json`. `PI_CODING_AGENT_DIR`, when set, changes this global directory. Starting bots in a different workspace does not stop them from loading global configuration.

Pi also loads workspace-local MCP configuration from `.pi/mcp.json`. To make an MCP server available to Matato bots without adding it to your coding sessions, register it only in Matato's workspace:

```sh
cd ~/.config/matato-pi/workspace
# Replace the example URL with your server's actual MCP endpoint.
pi mcp add --local t3-code --url http://127.0.0.1:1234/mcp
pi mcp list
```

This writes `~/.config/matato-pi/workspace/.pi/mcp.json`. Development uses `~/.config/matato-pi-dev/workspace`; a custom data directory uses `<data-directory>/workspace`. Run the commands as the same OS user as Matato, then restart the bot sessions.

If you previously registered the server globally, remove that global entry with `pi mcp remove t3-code` before adding the local entry. A local entry overrides a global server with the same name; other global servers remain available.

This separates configuration, not permissions. Any Pi session started in Matato's workspace can load its local MCP configuration. A local T3 installation must expose a supported external MCP endpoint or stdio command; tools injected into an existing T3 session are not automatically available to Matato bots.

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
