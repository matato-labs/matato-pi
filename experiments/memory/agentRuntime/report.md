# Local chat runtime for the memory experiment

## Result

A real Qwen3 1.7B Q8 model runs on this machine through llama.cpp CPU inference. Pi 1.2.0 uses its loopback OpenAI Chat Completions endpoint. No hosted inference, app credentials, app changes, global installs, or user configuration changes were used.

The official 1.7B Q8 file is 1,834,426,016 bytes (1.71 GiB). It stays below the download budget and avoids a third-party quantization. This is a useful small tool-calling baseline, not a claim that a 1.7B model can reliably handle complex agent tasks. A larger model or router is not needed for this first integration.

## Reproduce

Run from the repository root. Requires the existing `pi` executable on PATH, Node.js, bash, curl, tar, and sha256sum. No npm install is needed.

```sh
bash experiments/memory/agentRuntime/setup.sh
node experiments/memory/agentRuntime/smoke.mjs
```

The smoke command starts and stops only its own server. It refuses to use an occupied port. Readiness is bounded to about 61 seconds, the direct chat request to 120 seconds, and Pi to 180 seconds. Cleanup sends SIGTERM to its own server and escalates after five seconds. Downloads have a 900-second timeout per attempt and two retries. Interrupted downloads remain inside `.cache/` and are replaced on retry.

For a persistent endpoint, run this in a terminal and stop it with Ctrl+C:

```sh
bash experiments/memory/agentRuntime/server.sh
```

In a second terminal:

```sh
curl --fail http://127.0.0.1:18081/health
bash experiments/memory/agentRuntime/piLocal.sh \
  --mode json --tools read \
  --system-prompt 'Use read to inspect the requested synthetic file, then answer.' \
  'Read fixture.txt and report its verification code.'
```

The fixture is created by the smoke check. The Pi wrapper changes its working directory to `experiments/memory/agentRuntime/.cache/workspace/`. Give explicit extensions and external fixture paths as absolute paths. CLI arguments after the wrapper name pass through to Pi. Examples: `--print`, `--mode json`, `--tools read`, `--extension /absolute/path/tool.ts`, `--system-prompt '...'`. Explicit `--extension` still loads despite `--no-extensions`, as documented by Pi. Tool extensions can use `pi.registerTool()`; no custom provider extension is required.

## Integration handoff

All paths below are relative to the repository root.

| Item | Path/value |
| --- | --- |
| CPU server | `experiments/memory/agentRuntime/.cache/llama-b12125/llama-server` |
| Model | `experiments/memory/agentRuntime/.cache/Qwen3-1.7B-Q8_0.gguf` |
| Pi model configuration template | `experiments/memory/agentRuntime/models.json` |
| Generated isolated Pi config | `experiments/memory/agentRuntime/.cache/piAgent/` |
| Pi invocation wrapper | `experiments/memory/agentRuntime/piLocal.sh` |
| Server invocation wrapper | `experiments/memory/agentRuntime/server.sh` |
| API base URL | `http://127.0.0.1:18081/v1` |
| Model ID / Pi provider | `qwen3-1.7b-local` / `memory-local` |
| Dummy API key | `local-only-no-secret` (not a production credential) |

The server uses one slot, 8,192 context tokens, four CPU threads, zero GPU layers, Jinja tool parsing, thinking disabled, 512 output tokens, and no web UI. CORS permits only `http://127.0.0.1:18081`. Do not expose it on a public interface. Other local processes can use this deliberately non-secret key.

Pi uses `openai-completions`, text-only input, zero cost metadata, and the same context/output bounds. Non-thinking sampling follows the model card: temperature 0.7, top-p 0.8, top-k 20, min-p 0, presence penalty 1.5. Seed 42 makes tests easier to compare, but does not guarantee identical results across builds. No compatibility flags or protocol adapters were needed.

The wrapper puts Pi configuration, HOME, XDG cache, and session storage inside `.cache/`. It disables project trust, context discovery, discovered extensions, MCP, skills, templates, themes, catalog network refresh, telemetry, and session persistence. Compaction and retries are off for bounded tests. Default tool selection is `read`. This is configuration isolation, not an operating-system sandbox. Future memory tools still need their own path and input validation. The smoke-only extension blocks every tool call except a read of the exact synthetic fixture.

## Sources and integrity

Full URLs and SHA-256 values are recorded in `sources.json`. Setup verifies both archives/model before use.

- llama.cpp release `b12125`, reported commit `7d516e25e`, Linux x86-64 CPU binary. Archive SHA-256: `d23ae67c28cdae4b1fa5a4687442c787d0ef0e89d93512056e353b10495251ae`.
- Qwen official repository `Qwen/Qwen3-1.7B-GGUF`, revision `90862c4b9d2787eaed51d12237eafdfe7c5f6077`, Apache-2.0. Model SHA-256: `061b54daade076b5d3362dac252678d17da8c68f07560be70818cace6590cb1a`.

Discovery used the live GitHub release-list API and the Hugging Face model API with blob metadata. GitHub's latest-release API returned a marker release without CPU assets, so setup pins an actual release-list asset instead. Raw API responses and upstream function-calling/model documentation remain in ignored `.cache/`. The cache is ignored by `experiments/memory/.gitignore`.

Read the complete installed Pi README and `models.md`, `extensions.md`, `custom-provider.md`, plus the relevant local-model, configuration, environment, CLI, and JSON stream references. The native OpenAI-compatible endpoint plus `models.json` is the smallest documented integration.

## Verification evidence

`evidence.json` records an actual smoke run. Unabridged events, direct chat response, stderr, server timing, and the latest result are in ignored `.cache/piSmoke.jsonl`, `.cache/chatSmoke.json`, `.cache/piSmoke.stderr.log`, `.cache/serverSmoke.log`, and `.cache/smokeResult.json`.

The check asserts a direct local chat response, then writes a fresh random code into a synthetic file. The prompt contains the file path but not the code. Pi receives a genuine streamed tool call, executes its built-in `read`, returns the file content, and receives a second model response containing the exact code. Assertions require successful tool execution and a final normal stop. This checks tool selection, argument parsing, streaming, real execution, tool-result ingestion, and answer grounding without a simulated model.

Both smoke runs passed. The final configuration took 19.400 seconds total, with 17.488 seconds in Pi and one real read. The initial run took 23.241 seconds total; model generation was about 10.8–11.0 tokens/second. Pi stderr was empty. Port 18081 had no listener after each cleanup. Shell syntax and Node syntax checks passed. llama.cpp reported and corrected one model metadata warning: the `</s>` token had an incorrect token type. No errors occurred.

Not checked: Matato app integration, memory quality, long-context behavior, multiple-tool selection, production workloads, malicious-input resistance, or OS-level network blocking. Small-model correctness beyond these synthetic checks remains unproven.
