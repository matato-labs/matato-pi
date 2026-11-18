# Matato Pi agent guide

## Active application

The application is TypeScript: one Fastify/WebSocket backend and React UI serve both Electron and the private web app.

## Internal references

The `.agents/` directory contains extra information about how the system works and how to use it. Read only the documents you need for the current task.

- [Delivery worker contract](.agents/contract.md): worker integration and behavior.
- [Matato worker provenance](.agents/PROVENANCE.md): scheduler and watcher source and adaptations.
- [Sessions API](.agents/API.md): session integration and usage.
- [Testing guide](.agents/testing.md): test layout, rules, and commands.

## Pull requests and releases

Every PR title must use Conventional Commits with a required component scope:
`type(component): description`. Use `feat`, `fix`, `perf`, `docs`, `style`,
`refactor`, `test`, `build`, `ci`, `chore`, or `revert`. Examples:
`fix(cli): preserve the service key`, `feat(backend): add setup`, and
`chore(api): update tooling`.

## Checks

From the repository root:

```sh
npm ci
npm run check
npm test
matis check -f .
```

For shared Pi tools, run `npm ci --ignore-scripts`, `npm run check`, and `npm test` from `pi-package/`.

## UI

On mobile (viewport width below 900px), buttons must always show only an icon, including Save, Cancel, and destructive confirmations. Keep an accessible name with `aria-label` and a touch target of at least 44 × 44px. Use the shared `Action` and `ActionLink` components so this rule applies consistently. Desktop buttons may show text labels.

## Code readability

Use blank lines between imports, declarations, functions, and distinct logical steps. Optimize for readability, not minimum line count. Never remove useful spacing to meet line limits.

## Boundaries and safety

- Strict TypeScript: precise types, no explicit `any` or `unknown`, and `Array<Type>` rather than `Type[]`. Use camelCase for new filenames/functions/variables and guard clauses rather than deep nesting.
- Use Drizzle SQL migrations in `src/storage/migrations` for schema changes. Generate incremental migrations with `db:generate`; startup and `db:migrate` apply pending migrations through the Drizzle migrator. Databases from before the initial migration require a fresh install; never automatically wipe or baseline them.
