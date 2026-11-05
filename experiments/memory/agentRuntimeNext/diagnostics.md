# Bounded payload diagnostic

Result: failed. Exactly two additional real smoke runs. No task, prompt, tool result, or assertion changes. No compatibility fix was justified.

## Evidence

All paths below are relative to this directory.

| Attempt | Evidence | Logs | Result | Wall time | Tokens (input / output / cached input) |
| --- | --- | --- | --- | --- | --- |
| Initial, preserved byte-for-byte | `initialFailure.json` | `.cache/smoke.{jsonl,stderr.log,server.log}`; archival copies `.cache/initialFailure.{jsonl,stderr.log,server.log}` | Real read succeeded; final said file missing | 43.036 s | 771 / 76 / 763 |
| Diagnostic, temperature 0, seed 42 | `diagnosticAttempt.json` | `.cache/diagnostic.{jsonl,stderr.log,server.log}` | Same failure | 39.576 s | 770 / 72 / 759 |
| Recommended sampling | `samplingAttempt.json` | `.cache/sampling.{jsonl,stderr.log,server.log}` | Real read succeeded; final treated code as a hash and denied access | 36.048 s | 770 / 68 / 763 |

`evidence.json` retains the last failed attempt. `diagnostics.json` records checked payload findings, usage totals, and cleanup. Each attempt reports real Pi usage. The two additional runs took 75.624 seconds, excluding preparation and analysis: 1,540 input + 140 output + 1,522 cached-input tokens (3,202 total). Configured local cost is zero; this does not measure electricity cost.

## Actual outgoing Pi 1.5 payload

`.cache/payloadTrace.jsonl` and `.cache/samplingPayloadTrace.jsonl` each contain two `before_provider_request` payloads. The explicit `.cache/payloadTrace.ts` extension only appends `JSON.stringify(event.payload)` and returns nothing. It does not intercept tools, change results, or replace payloads.

Both first payloads exclude the random file code. Both second payloads contain the exact code plus newline as a string in a `role: "tool"` message. Its `tool_call_id` matches the preceding assistant `read` call. Thus Pi did not omit or corrupt the successful read result.

The recommended run's two actual payloads both contain `temperature: 0.7`, `top_p: 0.8`, `top_k: 20`, `min_p: 0`, and `seed: 42`. The isolated agent config was copied from `models.json` before that run, and server defaults used the same sampling values. Snapshots: `.cache/models.sampling.json`, `.cache/server.sampling.sh`.

The GGUF's embedded template was extracted without inference to `.cache/chatTemplate.jinja`. It handles string tool content by enclosing it in `<tool_response>` under a user turn; it does not require a tool-result name. No verified template incompatibility was found by inspection. The actual llama-rendered prompt was not captured. These results rule out a missing Pi tool-result payload, but do not isolate model behavior from server/template behavior.

## Final state and reproduction

`smoke.mjs`, `models.json`, and `server.sh` were restored byte-for-byte to their pre-diagnostic versions. `.cache/piAgent/models.json` also matches the restored config. No final config edits remain. The normal smoke invocation loads no diagnostic extension:

```sh
experiments/memory/agentRuntimeNext/setup.sh
node experiments/memory/agentRuntimeNext/smoke.mjs
```

The unchanged smoke test is reproducible, not passing. A future run replaces `evidence.json` and `.cache/smoke.*`; the separate attempt JSON files and archival initial logs preserve this round.

Both runs checked port 18082 before launch and refused an occupied port. Each owned Pi/server process exited, each synthetic file was removed, and the port was free afterward. A final check confirmed all four owned PIDs absent, no synthetic smoke files, and no listener on port 18082. Syntax checks passed for the restored JavaScript and shell files. No third smoke run, alternate model, altered prompt, fake result, production edit, sibling-runtime edit, or README edit was made.
