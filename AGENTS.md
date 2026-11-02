# Pi Bot agent guide

## Active application

The application is TypeScript: one Fastify/WebSocket backend and React UI serve both Electron and the private web app. See `docs/desktopRunbook.md` for setup, operation and verification.

## Pull requests and releases

Every PR title must use Conventional Commits with a required component scope:
`type(component): description`. Use `feat`, `fix`, `perf`, `docs`, `style`,
`refactor`, `test`, `build`, `ci`, `chore`, or `revert`. Examples:
`fix(cli): preserve the service key`, `feat(backend): add setup`, and
`chore(api): update tooling`. Use `feat`, not `feature`. Choose the main affected
component, such as `cli`, `backend`, `api`, `desktop`, `ui`, `storage`, or `release`.
Unscoped titles such as `fix: preserve the service key` must fail the check.

Mark breaking changes with `!` after the scope, for example
`feat(backend)!: change the configuration format`, and describe the migration in the PR body. A `BREAKING CHANGE:` footer
in the final commit also marks a breaking release. The PR-title check must pass.

Squash-merge PRs and use the validated PR title as the squash commit title. Do not
replace it with an unprefixed message. semantic-release reads commits on `main`:
`fix` and `perf` produce patch releases, `feat` produces minor releases, and
breaking changes produce major releases. Other types do not release by default.
Use the same convention for any direct commits to `main`.

Releases run automatically after changes reach `main`. Do not create release
tags or edit package versions manually. The workflow calculates the version,
builds both Linux backend packages, then publishes a GitHub Release with tags,
notes, archives, and checksums. It does not publish to npm or deploy to machines.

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
