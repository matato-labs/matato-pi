# Pi Bot

A local Pi agent workspace for Electron and the web. Both entry points share the same TypeScript backend, UI, SQLite data, agent conversations, automations, bot messaging, and Discord/Telegram integrations.

## Run

Use Node.js 24 or newer and an installed Pi CLI:

```sh
npm ci            # Install dependencies
npm run build     # Build the web UI and backend
npm start         # Start the private web server
# Or, instead:
npm run desktop   # Build and open the Electron app
```

Do not run desktop and web against the same data directory simultaneously. The API has no user login and must remain private.

- [Run, configure, create the database, and recover](docs/desktopRunbook.md)
- [Development checks and safety rules](AGENTS.md)

Start with a fresh data directory. `npm run db:migrate` optionally initializes the application database before startup; it creates the initial schema or validates an existing one, without importing data or applying upgrades. Incompatible schemas are rejected, never automatically wiped. The shared Pi tool package remains in `pi-package/`.
