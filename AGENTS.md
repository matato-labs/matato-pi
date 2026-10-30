# Pi Bot agent guide

## Active application

The active application is TypeScript: one Fastify/WebSocket backend and React UI serve both Electron and the private web app. Phoenix is retained under `legacy/elixir/` for comparison and rollback, not as a runtime dependency. See `docs/desktopRunbook.md`, `docs/electronMigrationPlan.md`, and `docs/desktopVerification.md`.

## Checks

From the repository root:

```sh
npm ci
npm run check
npm test
atlas report -f .
atlas check -f .
npm run make
PI_BOT_ELECTRON_PATH="$PWD/out/Pi Bot-linux-x64/piBot" npm run test:electron
```

For shared Pi tools, run `npm ci --ignore-scripts`, `npm run check`, and `npm test` from `pi-package/`.

For the archived baseline, run `MIX_ENV=test mix precommit --max-cases 1` from `legacy/elixir/` to isolate its shared global fixtures; concurrency tests still exercise their own workers. Its own `AGENTS.md` retains the Phoenix guidelines. After compiling that baseline, run `PR10_LEGACY_PARITY=1 npm exec vitest -- run tests/legacyContractParity.test.ts` from the repository root for the opt-in differential HTTP check.

## Boundaries and safety

- Strict TypeScript: precise types, no explicit `any` or `unknown`, and `Array<Type>` rather than `Type[]`. Use camelCase for new filenames/functions/variables and guard clauses rather than deep nesting.
- Domain services use injected ports. Storage, Pi, channel transports and process lifecycle are adapters. HTTP routes and UI must not query SQLite directly. Keep dependency-cruiser and Atlas limits unchanged.
- Validate untrusted wire input once at its boundary; do not repeat runtime shape checks on already-typed domain values.
- Keep the legacy physical SQLite schema, encrypted secret compatibility, transcript/media ownership, durable turn/delivery reservations and source-key semantics. Do not use `drizzle-kit push` on adopted data.
- Login/access management was intentionally removed. Keep the unauthenticated API private and retain process-scoped bridge credentials, Host/Origin checks, sender restrictions, sandboxing and context isolation.
- Desktop and web share one data directory and exclusive ownership lease. Never release uncertain Pi ownership or automatically replay uncertain work. Respect startup quarantine after unconfirmed shutdown.
- Reuse the actual vendored Matato scheduler/watcher. Preserve Quantum-compatible cron syntax, DOM/DOW AND matching and skipped nonexistent/ambiguous local times through the Croner adapter. Do not replace it with an ad hoc scheduler.
- Preserve existing navigation and workflows; do not redesign during parity fixes.
- Tests use temporary directories/databases, fixture Pi and mocked providers. Never validate against user data, real credentials, enabled production jobs or live sends.
- Add meaningful regressions for behavior changes. Distinguish assertions, native/browser observations and unverified platform/provider behavior; test counts alone are not parity proof.
- Do not start recurring production workers as a validation step. Archive changes must not remove the preserved baseline inventory.
