# Global memory permission: browser verification

## Result

PASS on `http://127.0.0.1:43828`, using the production React UI and real Fastify API/SQLite application. The official browser runner reported `PASS`, no failures, and `cleanupComplete: true`. Console evidence reported zero errors and warnings. All captured HTTP requests succeeded; the three message commands returned 204.

This is a UI permission test, not an LLM or memory-tool accuracy test. `tests/memoryBrowserFixture.ts` injects `createPi` with the existing `tests/piFixture.mjs` synthetic transport and closures to the real application bridge. It imports no prototype memory tools. No LLM API, local model service, or personal data was used.

## Setup and execution

Read `browser-testing` and `verify-me`. Checked that Bun, the installed `playwright-cli`, and `/usr/bin/brave` were available. Confirmed port 43828 was unused. Ran `npm run build` to refresh `dist/ui`; it passed with the existing large-chunk warning.

The fixture uses `createApplication` with explicit port, isolated data/session directories, `dist/ui`, `startWorkers: false`, and disabled telemetry. It then starts only `services.sessions`. Each run creates a fresh ignored directory under `experiments/memory/generated/memoryBrowser-<unique>`, including an isolated synthetic HOME. It never starts the normal application or model services.

Used the official runner with fresh Brave sessions:

```sh
bun /home/leon/workspace/projects/matato-skills/skills/browser-testing/scripts/runBrowser.ts \
  --repo "$PWD" \
  --url http://127.0.0.1:43828 \
  --startCommand 'PORT=43828 node --import tsx tests/memoryBrowserFixture.ts' \
  --scenario /tmp/memoryBrowserPermission.json
```

Discovery runs supplied fresh snapshots for all accessible targets. No CSS selectors or fixed element refs were used. The final scenario used these steps:

1. Click `link "New bot"`. Fill `textbox "Name"` with `Memory Browser Bot` and `textbox "Instructions"` with synthetic instructions. Select `fixture/test` in `combobox "Model"`. Click `button "Save bot"`.
2. Assert the visible permission label and `Ready for a task`. Inspect the snapshot: `checkbox "Allow global memory changes for this message"` has no checked state.
3. Check that checkbox. Assert its visible accessibility snapshot includes `[checked]`. Fill `textbox "Message"` with `Synthetic granted memory message`; click `button "Send"`.
4. Assert `button "Send" [disabled]` and the first message. Inspect the snapshot: the checkbox is now unchecked.
5. Fill and send `Synthetic ungranted memory message` without granting permission. Assert the disabled Send button and the second message. Inspect the unchecked checkbox.
6. Fill `Synthetic restored draft without permission`, check the permission, and assert `[checked]`. Click `link "New bot"`; assert `Bot settings`. Click `link "Conversations"`, then `link "Memory Browser Bot"`.
7. Assert the restored draft text. Inspect the snapshot: the draft returned, but the checkbox is unchecked. Send the restored draft. Assert the disabled Send button and the message.

The disabled Send assertions ensure that a failed submit retaining its draft cannot pass solely because the draft contains the expected message text.

## Actual request evidence

Final session: `F2jit-EIGknY`. All three requests targeted `POST /api/ui/sessions/F2jit-EIGknY/command` and returned 204. The runner collects request details and response bodies, but not request bodies. While its own browser session remained open, read the actual bodies with the installed CLI from its artifact working directory:

```sh
playwright-cli cli -s=matato-matatoBrowserUEx20h request-body 28
playwright-cli cli -s=matato-matatoBrowserUEx20h request-body 37
playwright-cli cli -s=matato-matatoBrowserUEx20h request-body 68
```

Exact bodies, in order:

```json
{"type":"prompt","message":"Synthetic granted memory message","allow_global_memory_write":true}
{"type":"prompt","message":"Synthetic ungranted memory message"}
{"type":"prompt","message":"Synthetic restored draft without permission"}
```

An assert-based evidence check verified these three JSON objects exactly. It also verified unchecked states in final-run snapshots 10, 19, 23, and 39, the checked state before navigation in snapshot 31, and restored draft text in snapshot 39. The flag is omitted, not false, for ungranted messages.

Read the final screenshot with the image reader. It showed the synthetic reply, settled conversation, cleared composer, disabled Send button, and unchecked permission. The long `x` reply comes from the existing Pi transport fixture. Read screenshots from discovery and preliminary runs too.

Additional checks passed: `tsc --noEmit`, targeted `oxlint --deny-warnings tests/memoryBrowserFixture.ts`, and targeted fixture formatting.

## Cleanup and limits

The final runner owned application PID 267318 and browser session `matato-matatoBrowserUEx20h`. It closed its session and application process group. Confirmed PID 267318 was absent and port 43828 had no listener. No other application, browser session, or service on ports 18081/18082 was attached to or stopped.

One discarded diagnostic run used temporary fixture-level raw-request instrumentation. That instrumentation interfered with request parsing and produced submit errors; it was removed. Its shell command later timed out during evidence collection. Its owned application process group (PID 234145) and named browser session were explicitly closed and checked. This was not treated as a production UI failure or a passing run. The clean final run above is authoritative.

Completed-run artifacts were deleted with the official runner cleanup command after screenshots and evidence were read. The interrupted run's artifacts were deleted separately after its owned processes were closed. Temporary scenarios, logs, request-body evidence, and all six fixture-owned synthetic data directories were removed. Only this report and `tests/memoryBrowserFixture.ts` remain from this browser task.

This test covers per-message UI consent, actual JSON propagation, reset after send, and draft/navigation non-persistence. It does not test real model responses, memory tool execution, backend authorization rules, Electron packaging, other browsers, or reload persistence. API tests cover actual global-memory authorization separately.
