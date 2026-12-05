# Matato Pi agent guide

## Active application

The Docker server serves the Fastify/WebSocket API and React workspace UI. The separately installed Electron client connects to that server or displays its own offline setup screen. Do not embed server workers in Desktop. See [deployment and recovery](docs/dockerDeployment.md).

## Internal references

Read the [testing guide](.agents/testing.md) only when you need details on test layout, rules, or commands.

Use the [Matato Pi VM skill](.agents/skills/matato-pi-vm/SKILL.md) when the user explicitly asks to connect to the Omarchy VM or run a PR's desktop app there.

## Pull requests and releases

Every PR title must use Conventional Commits with a required component scope:
`type(component): description`. Use `feat`, `fix`, `perf`, `docs`, `style`,
`refactor`, `test`, `build`, `ci`, `chore`, or `revert`. Examples:
`fix(cli): preserve the service key`, `feat(backend): add setup`, and
`chore(api): update tooling`.

## Artifact builds

Keep one build recipe per artifact: `Dockerfile` for the server image and `scripts/buildDesktop.sh` for the Desktop installer. CI and releases must use those recipes.

## Checks

From the repository root:

```sh
npm ci
npm run check
npm test
matis check -f .
```

For shared Pi tools, run `npm ci --ignore-scripts`, `npm run check`, and `npm test` from `pi-package/`.

## Database queries

- Run application queries and transactions through Drizzle in `src/storage/`.
  Use typed builders for ordinary reads and writes.
- For complex SQLite queries, use Drizzle's `sql` template with `db.all`, `db.get`,
  or `db.run`, or compose a named `sql` fragment in a builder. Bind values with
  `${value}` in templates or `sql.placeholder()` in prepared builders. Do not
  concatenate SQL or use `sql.raw()`. Allowlist dynamic columns and sort orders.
- Preserve transaction behavior. Prepare repeated queries when measurements show
  a benefit. Keep native driver access for connection setup and instrumentation.

## UI

On mobile (viewport width below 900px), buttons must always show only an icon, including Save, Cancel, and destructive confirmations. Keep an accessible name with `aria-label` and a touch target of at least 44 × 44px. Use the shared `Action` and `ActionLink` components so this rule applies consistently. Desktop buttons may show text labels.

## Code readability

Use blank lines between imports, declarations, functions, and distinct logical steps. Optimize for readability, not minimum line count. Never remove useful spacing to meet line limits.

## Boundaries and safety

- Strict TypeScript: precise types, no explicit `any` or `unknown`, and `Array<Type>` rather than `Type[]`. Use camelCase for new filenames/functions/variables and guard clauses rather than deep nesting.
- Use Drizzle SQL migrations in `src/storage/migrations` for schema changes. Generate incremental migrations with `db:generate`; startup and `db:migrate` apply pending migrations through the Drizzle migrator. Databases from before the initial migration require a fresh install; never automatically wipe or baseline them.
