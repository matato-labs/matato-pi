# Pi Bot

A local Pi agent workspace for Electron and the web. Both entry points share the same TypeScript backend, UI, SQLite data, agent conversations, automations, bot messaging, and Discord/Telegram integrations.

## Run

Use Node.js 24 or newer and an installed Pi CLI:

```sh
npm ci
npm run build
npm start          # private web server
# Or, instead:
npm run desktop   # Electron
```

Do not run desktop and web against the same data directory simultaneously. The API has no user login and must remain private.

- [Run, configure, create the database, and recover](docs/desktopRunbook.md)
- [Migration architecture and acceptance requirements](docs/electronMigrationPlan.md)
- [Verification evidence and remaining limits](docs/desktopVerification.md)
- [Preserved baseline and acceptance checklist](docs/parityChecklist.md)
- [Development checks and safety rules](AGENTS.md)

The former Phoenix application is archived in `legacy/elixir/`; it is not needed to run the replacement. Start with a fresh data directory; Elixir data import is unsupported. Use `npm run db:migrate` to initialize the application database before startup if desired. The shared Pi tool package remains in `pi-package/`.
