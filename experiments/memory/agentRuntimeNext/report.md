# Stronger local runtime candidate — blocked by tool-result failure

This is developer setup, **not production memory acceptance**. Qwen3-4B-Instruct-2507 Q8_0 loads and calls the actual Pi read tool, but all three fresh-code smoke attempts failed to use its successful result. Do not promote this candidate as reliable or use these runs as a memory benchmark outcome. No production memory implementation or data was accessed.

## Selection and pins

Selected the requested newer 4B non-thinking instruction model rather than downloading a second 8B model. Q8_0 is 4,280,405,600 bytes (3.99 GiB), below the approximate 5 GB download bound and comfortably inside this machine's available RAM. The official Qwen card describes improved instruction following/tool use; this claim does not establish reliability here. No GPU is used.

The official Qwen GGUF repository lookup returned HTTP 401. The live public Hugging Face API found the Unsloth conversion instead. `sources.json` records the official base-model revision and the conversion's exact revision, filename, size, and LFS content digest. This is an Unsloth quantization, not a Qwen-published GGUF.

```text
Model: experiments/memory/agentRuntimeNext/.cache/Qwen3-4B-Instruct-2507-Q8_0.gguf
Source: https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/a06e946bb6b655725eafa393f4a9745d460374c9/Qwen3-4B-Instruct-2507-Q8_0.gguf
SHA-256: 391c1e410fd9f4cf2de2b510273b56a84c19ce18f4fa3bfb3774031dac4ef068
Pi selector: memory-local-next/qwen3-4b-instruct-2507-local
Endpoint: http://127.0.0.1:18082/v1
API: openai-completions
Local dummy key: local-only-no-secret
```

`setup.sh` reuses the sibling's existing llama.cpp b12125 binary/archive, verifies their digests, and does not modify them. It verifies the downloaded GGUF before promoting its `.part` file. All downloads, isolated Pi configuration, temporary files, and raw logs stay in this directory's ignored `.cache/`. Nothing is installed globally. No hosted inference is used; public HTTP requests fetch metadata and model bytes only.

## Files and launch

`setup.sh` downloads/verifies the model and copies `models.json` into the isolated agent directory. `server.sh` owns the foreground server. `environment.sh` exports isolated Pi configuration for an app trial. `piLocal.sh` launches fixed Pi 1.5.0 from an empty synthetic workspace. `smoke.mjs` owns its test processes and captures usage/results. The JSON evidence and `diagnostics.md` preserve failures.

From repository root:

```sh
experiments/memory/agentRuntimeNext/setup.sh
experiments/memory/agentRuntimeNext/server.sh
```

Exact server argv, with cwd `experiments/memory/agentRuntimeNext`:

```sh
../agentRuntime/.cache/llama-b12125/llama-server \
  --model .cache/Qwen3-4B-Instruct-2507-Q8_0.gguf --alias qwen3-4b-instruct-2507-local \
  --host 127.0.0.1 --port 18082 --n-gpu-layers 0 \
  --api-key local-only-no-secret --cors-origins http://127.0.0.1:18082 \
  --threads 4 --threads-batch 4 --ctx-size 8192 --parallel 1 --predict 1024 \
  --temp 0 --jinja --reasoning off --no-ui
```

The server refuses an occupied port. It binds loopback only. Stop this foreground process with Ctrl+C; do not kill unrelated listeners or attach to another model. Context is 8192; output is at most 1024 per model turn. Jinja uses the GGUF's tool template. Thinking is off both in Pi and llama.cpp. Temperature 0 with request seed 42 is the final reproducible configuration, not a claim of hardware-independent determinism. The bounded diagnostic also tried Qwen's recommended temperature 0.7/top_p 0.8/top_k 20/min_p 0 and failed; it restored the final configuration.

For an app trial, source the environment and pass the provider/model selector through the application's normal configuration:

```sh
source experiments/memory/agentRuntimeNext/environment.sh
# Provider: memory-local-next; model: qwen3-4b-instruct-2507-local; thinking: off
# Use the application's normal Pi --session <path> and explicit extension/tool args.
```

The direct wrapper accepts the same caller arguments and does **not** impose `--no-session` or a tool allowlist. Its exact Pi argv prefix is:

```sh
/home/leon/.local/share/mise/installs/pi/1.5.0/pi/pi \
  --offline --no-approve --no-extensions --no-mcp \
  --no-skills --no-prompt-templates --no-themes --no-context-files \
  --provider memory-local-next --model qwen3-4b-instruct-2507-local --thinking off
```

Use explicit `-e <extension>` to load a trial extension when using this wrapper. Do not use the synthetic workspace wrapper as a general project agent without reviewing its cwd/resource restrictions. The app can instead use the installed Pi binary directly with `environment.sh`. No real app trial was run by this setup task. Isolated configuration is not an OS filesystem sandbox.

## Real smoke evidence

With port 18082 free and no separately running server:

```sh
node experiments/memory/agentRuntimeNext/smoke.mjs
```

The test creates an unpredictable filename/code, asks Pi to use `read`, and never includes the code or an `@file` attachment in the prompt. It verifies a successful real tool execution, returned code, final assistant answer, model identity, usage, process exit, synthetic-file removal, and free port. A failure exits nonzero. Only this test supplies `--no-session --tools read`; the app wrapper does not.

| Attempt | Real read | Correct final answer | Total wall time | Input / output / cached-input tokens |
| --- | --- | --- | --- | --- |
| `initialFailure.json` | yes | no | 43.036 s | 771 / 76 / 763 |
| `diagnosticAttempt.json` | yes | no | 39.576 s | 770 / 72 / 759 |
| `samplingAttempt.json` | yes | no | 36.048 s | 770 / 68 / 763 |

`evidence.json` is the last attempt, which used recommended sampling plus a logging-only diagnostic extension; it does not represent the restored temperature-0 configuration. `initialFailure.json` records that configuration without the diagnostic extension. The reproducible smoke script has no diagnostic extension. Its next execution replaces `evidence.json`, not the preserved attempt files.

Pi 1.5 serialized the exact code as string content in the tool-role message with the correct call ID. Thus missing/corrupt Pi tool-result serialization is not the observed cause. The model claimed missing access after a successful read. Model versus llama.cpp rendering/decoding behavior remains unresolved; the actual rendered prompt was not captured. See `diagnostics.md` for payload-log paths and checks.

Every attempted server/Pi process was owned and stopped. All synthetic files were removed, and port 18082 was free after each run. The occupied-port refusal was also checked without attaching. Pi docs read before configuring: full 1.5.0 README, models, extensions, CLI, environment variables, models configuration, configuration, security, and the provider-payload extension example.

Skipped additional model downloads, production acceptance, whole-repository checks, and real app integration. Risk: this candidate currently fails even the basic tool-result smoke test; its tool-call syntax alone is not sufficient for a production trial to be valid.
