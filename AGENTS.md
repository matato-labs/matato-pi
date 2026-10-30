# Pi Bot agent guide

## Active application

The application is TypeScript: one Fastify/WebSocket backend and React UI serve both Electron and the private web app. See `docs/desktopRunbook.md` for setup, operation and verification.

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

## Boundaries and safety

- Strict TypeScript: precise types, no explicit `any` or `unknown`, and `Array<Type>` rather than `Type[]`. Use camelCase for new filenames/functions/variables and guard clauses rather than deep nesting.
- Domain services use injected ports. Storage, Pi, channel transports and process lifecycle are adapters. HTTP routes and UI must not query SQLite directly. Keep dependency-cruiser and Atlas limits unchanged.
- Validate untrusted wire input once at its boundary; do not repeat runtime shape checks on already-typed domain values.
- Preserve transcript/media ownership, durable turn/delivery reservations and source-key semantics. Use standard ISO UTC timestamps and Node AES-256-GCM v1 secret envelopes; no older decryption formats are supported. Login/access-management tables are not part of the application schema.
- Require a fresh install for incompatible schemas. `db:migrate` creates the initial schema or validates the existing schema only; there is no import or migration framework. Keep generic schema validation and reject incompatible databases without modifying or automatically wiping them.
- Login/access management was intentionally removed. Keep the unauthenticated API private and retain process-scoped bridge credentials, Host/Origin checks, sender restrictions, sandboxing and context isolation.
- Desktop and web share one data directory and exclusive ownership lease. Never release uncertain Pi ownership or automatically replay uncertain work. Respect startup quarantine after unconfirmed shutdown.
- Reuse the actual vendored Matato scheduler/watcher with direct Croner native syntax, day-of-month/day-of-week OR matching and native DST behavior. Do not add a compatibility adapter or replace it with an ad hoc scheduler.
- Preserve existing navigation and workflows; do not redesign during unrelated fixes.
- Tests use temporary directories/databases, fixture Pi and mocked providers. Never validate against user data, real credentials, enabled production jobs or live sends.
- Add meaningful regressions for behavior changes. Distinguish assertions, native/browser observations and unverified platform/provider behavior; test counts alone are not behavior proof.
- Do not start recurring production workers as a validation step.
