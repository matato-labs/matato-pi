# Matato worker scheduler and watcher

Source: <https://github.com/LeonFelipeCordero/matato-pi>
Commit: `9e109998a5d487f7f8741b212eaa9835c24027c3`
Files: `worker/scheduler.ts`, `worker/watcher.ts`

The source package is private and has no consumable worker exports. These are the actual worker modules, not a replacement scheduler. The scheduling, overlap counting, replacement cleanup, failed-reload retention, polling guard and shutdown logic are unchanged.

Adaptations:

- ESM imports point to a local minimal input type; each job carries its database record.
- Watcher loader is required/injected and its diagnostic source defaults to `database:automations`. There is no JSON configuration fallback.
- The surrounding runtime injects Croner's configured timezone, validates all schedules (including disabled records), loads database rows, and runs durable sessions. No hooks, skill execution, print mode or daily sessions are used.
- Croner 11.0.0 avoids 10.0.1's past-due autumn-fold timers. `quantumSchedule.ts` composes its public APIs to preserve the former Quantum policy: day-of-month AND weekday, skipped nonexistent times, and skipped ambiguous times on both sides of a fold. The Matato scheduler/watcher sources are unchanged.

License status: the supplied upstream checkout contains no LICENSE/COPYING file and package.json declares no license. No third-party license is invented or implied here. The repository owner must confirm permission before redistribution of these vendored modules. This provenance notice must be retained.
