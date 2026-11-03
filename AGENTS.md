# Pi Bot agent guide

## Active application

The application is TypeScript: one Fastify/WebSocket backend and React UI serve both Electron and the private web app. See `docs/desktopRunbook.md` for setup, operation and verification.

## Pull requests and releases

Every PR title must use Conventional Commits with a required component scope:
`type(component): description`. Use `feat`, `fix`, `perf`, `docs`, `style`,
`refactor`, `test`, `build`, `ci`, `chore`, or `revert`. Examples:
`fix(cli): preserve the service key`, `feat(backend): add setup`, and
`chore(api): update tooling`.

Before creating or renaming a PR, validate its exact title locally:

```sh
npm run check:pr-title -- 'feat(cli): add setup'
```

This uses only Node.js. It does not enforce later title edits on GitHub.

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

## Code readability

Use blank lines between imports, declarations, functions, and distinct logical steps. Optimize for readability, not minimum line count. Never remove useful spacing to meet line limits.

## Boundaries and safety

- Strict TypeScript: precise types, no explicit `any` or `unknown`, and `Array<Type>` rather than `Type[]`. Use camelCase for new filenames/functions/variables and guard clauses rather than deep nesting.
- Use Drizzle SQL migrations in `src/storage/migrations` for schema changes. Generate incremental migrations with `db:generate`; startup and `db:migrate` apply pending migrations through the Drizzle migrator. Databases from before the initial migration require a fresh install; never automatically wipe or baseline them.
