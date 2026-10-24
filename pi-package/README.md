# Pi-bot automation package

Install from a checkout (Pi 1.2.0+):

```sh
pi install /absolute/path/to/pi-bot/pi-package
```

This is a **local package path**, not the repository root or a git subdirectory
specifier. Keep that checkout available. Pi loads TypeScript directly; no build
or additional runtime dependencies are needed (Pi provides TypeBox and its API).

The tools connect to the local server at `http://127.0.0.1:4000`.
For an external Pi process, run `pi` after installation. Optionally set the
numeric `PI_BOT_AGENT_ID` if intentionally acting for a known profile.

Without `PI_BOT_AGENT_ID`, `target: "current"` fails clearly; standalone jobs
remain available. Do not infer IDs from names or conversation IDs.

The server automatically supplies the package directory with `--extension` to
both conversation and standalone automation Pi children. Pi loads the resources
declared in `package.json`, so adding resources needs no Elixir changes. It keeps
normal installed resources enabled; no installation/settings mutation is
needed for server children. Resources live in the root-level `pi-package` folder.
The server resolves this folder relative to its source checkout, independently
of `PI_BOT_PACKAGE_ROOT` (the automation skill-hook lookup setting). It is not
bundled in OTP releases; keep the source checkout available at its build path.
Each child gets its own numeric `PI_BOT_AGENT_ID` (explicitly unset for
standalone); the server never changes its global environment per session.
The server HTTP listener must be running locally on port 4000; this package
does not start it.

The API has the existing private-deployment trust model: no authentication or
per-profile authorization is added. Keep the listener private or behind your
existing authenticated ingress. The extension can manage every job visible to
that API. Only load trusted Pi resources; server Pi processes retain the existing
`--approve` behavior.

See [the skill](skills/automations/SKILL.md) for cron, prompt and targeting rules.
**New jobs are enabled by default**, unless explicitly requested otherwise.
Associated jobs create a new profile conversation each run. Standalone jobs
continue using the existing independent execution path and optional skill hooks.
No worker, database client, or new scheduler is included.

## Development checks

```sh
cd pi-package
npm install --ignore-scripts
npm run check
npm test
```

Tests use a temporary local HTTP server, never a real automation API or worker.
