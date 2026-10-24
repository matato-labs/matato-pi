# Pi-bot automation package

Install from a checkout (Pi 1.2.0+):

```sh
pi install /absolute/path/to/pi-bot/pi-package
```

This is a **local package path**, not the repository root or a git subdirectory
specifier. Keep that checkout available. Pi loads TypeScript directly; no build
or additional runtime dependencies are needed (Pi provides TypeBox and its API).

For an external Pi process, configure the server origin, and optionally the
numeric profile ID if intentionally acting for a known profile:

```sh
PI_BOT_API_URL=http://127.0.0.1:4000 pi
```

Without `PI_BOT_AGENT_ID`, `target: "current"` fails clearly; standalone jobs
remain available. Do not infer IDs from names or conversation IDs.

The server automatically supplies the extension with `--extension` and the skill
with `--skill` to both conversation and standalone automation Pi children. It
keeps normal installed resources enabled; no installation/settings mutation is
needed for server children. Resources live in the root-level `pi-package` folder.
The server resolves this folder relative to its source checkout, independently
of `PI_BOT_PACKAGE_ROOT` (the automation skill-hook lookup setting). It is not
bundled in OTP releases; keep the source checkout available at its build path.
Each child gets `PI_BOT_API_URL` and its own numeric `PI_BOT_AGENT_ID` (explicitly
unset for standalone); the server never changes its global environment per
session. By default the API origin is `http://127.0.0.1:<endpoint HTTP port>`
(`PORT`, normally 4000), not the public HTTPS URL. Set server environment
`PI_BOT_API_URL` to override for a nonstandard listener/proxy/container address.
The origin must be reachable from the Pi child. The server HTTP listener must
be running; this package does not start it.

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
