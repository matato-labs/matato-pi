# Isolated single-call grammar investigation

Status: STOPPED. Native grammar defect confirmed, but the minimal derivative patch does not pass all regression checks. No verified fix, server binary, model configuration, readiness, or preflight result.

## Scope and evidence

Parent checkout HEAD: `7c60234f01a178fee75416e7c9c0119bd97a6b7e`.
Only new files under `experiments/memory/agentRuntime7bSingleCall/` belong to this task. The modified `pi-package/extensions/memory.ts`, `pi-package/tests/instructions.test.ts`, and `pi-package/tests/memory.test.ts` belong to another agent and were not edited here. No existing runtime, production source, harness, frozen case, history, README, dependency declaration, staging area, or commit was changed by this task.

Read `../productionTrial/referenceRunReport.md`, the actual 7B `model.log` lines 33221–33247, and `06-recall-budget/evidence.json` in `../generated/productionTrial-ONRzYo/`. The first assistant message contains 46 declared tool calls, before all 46 tool results. Its response ID is `chatcmpl-qZwxShcyuZw2zw1hjgPRQN9WbJztnBIr`, stop reason `length`, output 1024 tokens, duration 205826 ms. Server task 340 records 1024 generated tokens and the same parsed 46 calls at line 33247. Token logging shows repeated actual `<tool_call>` wrappers, not a display-only duplication. The later final assistant message is separate. No event or declared attempt is removed or rewritten here.

The control remains 16/24; the exploratory 7B remains diagnostic 20/24 and budget-invalid. Preventing multiple calls in one generated response would not enforce the frozen three-declared-attempt limit across a turn, improve retrieval, or prove any acceptance criterion.

## Upstream source

Fresh project-local source archive: `https://codeload.github.com/ggml-org/llama.cpp/tar.gz/refs/tags/b12125`.
Tag lookup: `https://api.github.com/repos/ggml-org/llama.cpp/git/ref/tags/b12125`.
Pinned upstream commit: `7d516e25ead4653169236b3f90d13f7bd8629724`.
Original source: `https://github.com/ggml-org/llama.cpp/blob/7d516e25ead4653169236b3f90d13f7bd8629724/common/chat-auto-parser-generator.cpp`.
Request input: `tools/server/server-common.cpp:1447` takes `parallel_tool_calls` from the request, defaulting to template capability. `common/chat-peg-parser.cpp` already uses the flag for the inner JSON list. `analyze_tools::build_tool_parser_json_native` repeats outer wrappers unconditionally. Its caller is `analyze_tools::build_parser`, selected by JSON_NATIVE mode.

The archive was extracted fresh, not hardlinked from shared build objects. No model weight was downloaded or copied. `originalBefore.json` records SHA-256 and sizes of 88 original runtime files, including the pinned binary and shared libraries, archive, configuration/scripts, and both official 7B GGUF shards. `originalAfter.json` rehashed all 88 original files: 88 matched, zero changed. The untouched upstream generator hash is `493e37757dde63ffc6f93a7584152156583c11ab64e6d090661c1b3a28f412c7`. Archive SHA-256: `6cf4fec3fdc5477b3aa5e053bec4144708c70a8e2c47ebe1f6d482ccdd58946b`.

## Pi configuration research

Before any model configuration change, read installed Pi 1.5.0 `docs/models.md` and `docs/models-configuration.md` in full, plus relevant configuration, settings, security, and llama.cpp cross-references. Read external SDK `model-config.js`, `api/simple-options.js`, and the `buildParams` implementation in `api/openai-completions.js`. Model configuration accepts arbitrary sampling fields; `resolveSamplingParams` merges defaults and request overrides; `Object.assign(params, samplingParams)` forwards them into the OpenAI body. No provider hook or extension is needed. The sampling field is distinct from server `--parallel` slot concurrency.

## Native regression result and stop

The delegated test agent wrote and ran `grammarRegression.cpp` and `grammarCheck.sh`. It used actual `autoparser::peg_generator::generate_parser`, `common_chat_peg_parse`, and `llama_grammar_init_impl`/`llama_grammar_accept_token`. Grammar checks require a fully completed grammar stack, not just a first parsed call. Inputs are fed both whole and bytewise. The test reads GGUF metadata with `gguf_init_from_file(..., {true, nullptr})`; it creates no model or inference context.

Both upstream Qwen template and the actual cached GGUF embedded template select JSON_NATIVE per-call wrappers. Their actual opening marker is `<tool_call>\n`; compact wrappers fail unchanged. Each template exercises both parallel flag values and 13 cases in two feed modes: 104 checks total. Cases include one call, trailing whitespace, multiple JSON calls inside a wrapper, repeated wrappers with no space/spaces/newlines, intervening text, malformed argument types, missing required arguments, broken/incomplete JSON, and a second malformed wrapper treated as text.

Original: **92/104 pass, 12 fail**, exit 1 as expected. Every failure is a repeated-wrapper case with parallel disabled; the original grammar fully completes and the actual parser dispatches two calls. Patched: **100/104 pass, four fail**, exit 1. The repeated-wrapper defect is blocked, single calls without extra trailing whitespace pass, inner-list multiple calls are rejected when disabled, and true still accepts multiple calls. However, all four single-call trailing-whitespace checks regress: grammar rejects `call + " \\n"`, while the parser accepts one call. No malformed-argument or intervening-text input unexpectedly passes. This is not a clean reliable proof. The requested stop condition applies; no further patch or runtime preparation was attempted.

`singleCall.patch` changes only the outer repetition in `common/chat-auto-parser-generator.cpp`; it is an **unverified rejected candidate**, retained as evidence, not a deployable correction. SHA-256: `b358c82ba1a9e29c6f455f15f83ba75c56215ac0c68c20e8068441ffa192a94e`. No task-specific memory fact or answer is in the patch, grammar, or generic search fixture.

Raw evidence remains in `.cache/grammar-baseline.log`, `.cache/grammar-patched.log`, `.cache/grammar-evidence.txt`, and `.cache/grammar-commands.log`. `sources.json` binds source, patch, fixture, logs, and test binary hashes. The only derivative executable is `.cache/grammar-build/grammarRegression`, SHA-256 `b7be7f3dacee91836a43d846f4a50fec18559df01c7217bf2aa46c40472cc2bc`; it is not llama-server. The baseline executable is separately retained.

Builds used portable CMake 3.31.6 inside this project cache (no system CMake installation), Release, static libraries, native/common code, no GPU backends, `GGML_NATIVE=OFF`, `GGML_CCACHE=OFF`, no server/tools/examples/tests/UI targets, and `cmake --build ... --target grammarRegression -j2`. Configure/build commands each had a 600 s bound; grammar executions had a 120 s bound. Native compilation completed without a blocker. The failure is functional, not a compiler failure. The script refuses to overwrite an existing test source/build directory rather than silently reusing baseline artifacts.

`bash -n grammarCheck.sh` passed. From the repository root, `matis check -f . --format json` and `matis report -f . --format json` both exited 0; check returned zero findings. The root report contains no owned C++/shell nodes, so this is **not** a complexity/nesting certification of the fixture. The fixture is 144 lines and its functions are below 100 lines; its nested test loop still needs readability review before future reuse. No README was changed.

No `models.json`, `server.sh`, `setup.sh`, or llama-server binary was created. Port 18084 was not bound. Therefore there is no derivative provider/model ID or runnable runtime metadata to approve. If a future reviewed fix passes, the runner should fingerprint the patch, source manifest and build provenance as well as its current models/server/binary/weight inputs; no runner change was made here.

## Limits

No llama-server, model load, inference, preflight, actual application service, or 24-case trial is authorized in this step. No real application database or credential file was opened. Public source downloads and CPU compilation are the only permitted preparation work. Parent independent review must precede commit or inference.

## V2 continuation — native pass; separate binary prepared, not executed

This section supersedes only the current preparation status. The earlier STOPPED result and **100/104 V1 failure remain valid historical evidence**. One authorized narrow correctness iteration produced `singleCallV2.patch`; there was no second candidate after its native run. The requested `NEWexperiments/...` path does not exist in this checkout; all writes stayed under the retained `experiments/memory/agentRuntime7bSingleCall/` folder. No other source, harness, model weight, service, database, credential, README, staging area, or commit was changed.

### Why V1 failed

Inspected `common/peg-parser.cpp` grammar emission, `common/json-schema-to-grammar.cpp:229`, `standard_json_tools`, actual generated GBNF, and native grammar stacks. PEG `space()` consumes whitespace using `std::isspace`, but its GBNF emission references the shared bounded schema rule:

```gbnf
space ::= | " " | "\n"{1,2} [ \t]{0,20}
```

`standard_json_tools` returns an optional wrapper for AUTO. Consequently the upstream outer `(tool-call? space)+` can repeat whitespace without consuming another wrapper. V1 changes that to `tool-call? space`; one trailing space exhausts the allowed branch, and the following newline fails. Native V1 trace: after the call, pending stack lengths `0,1,1`; after space, `0`; after newline, `Unexpected empty grammar stack after accepting piece`. This is a grammar/PEG whitespace mismatch, not a tokenizer, API fence, or post-parse problem.

V2 keeps the existing JSON parser and schema constraints. It uses `p.chars("[ \\t\\n\\r]", 0)` for the outer whitespace suffix and retains outer repetition only when `parallel_tool_calls` is true. This builder emits the exact unbounded character class in GBNF and recognizes the same class in PEG:

```gbnf
# parallel=false
root ::= tool-call | tool-calls
tool-calls ::= tool-call? [ \t\n\r]*
# parallel=true
# tool-call also retains its existing comma-separated inner-list support.
tool-calls ::= (tool-call? [ \t\n\r]*)+
```

After the call, space, and newline, V2's native trace consistently has completed and whitespace-continuation stacks with lengths `0,1`. The false branch has no path from that suffix to a second wrapper: its only continuation is one of space/tab/LF/CR. This grammar structure proves arbitrary-length legal outer JSON-whitespace sequences, not only the enumerated examples. The true branch still permits multiple wrappers. AUTO's existing optional no-call behavior is preserved; this does not force tool use on ordinary text responses. No additional call is ignored, truncated, or reinterpreted as text.

### Native verification matrix

`grammarRegressionV2.cpp` copies all 13 original cases and their expected outcomes byte-for-byte, with only the function name changed. It refactors the old nested runner into small functions, without changing input or trimming whitespace. Both default upstream Qwen2.5 and actual GGUF embedded templates are analyzed through the real generator. GGUF access uses metadata-only `gguf_init_from_file(..., {true, nullptr})`; there is no model or inference context. The actual template remains two bytes longer than upstream, but generated grammars are identical for each flag.

| Source variant | Checks | Passed | Failed | Exit |
| --- | ---: | ---: | ---: | ---: |
| Upstream reproduced | 104 | 92 | 12 | 1, expected defect |
| Retained V1 reproduced | 104 | 100 | 4 | 1, expected whitespace regression |
| V2 original cases | 104 | 104 | 0 | 0 |
| V2 original plus adversarial | 2240 | 2240 | 0 | 0 |

Each matrix uses both templates, parallel false/true, and whole/bytewise native feed. Added whitespace inputs cover all 84 nonempty combinations of space/tab/LF/CR with lengths 1–3; four homogeneous 257-character runs; and a 400-character mixed run. Each suffix is tested after one wrapper, before a second wrapper, and before text followed by a second wrapper. Empty suffix and repeated wrappers without whitespace remain in the original cases. Accepted false cases dispatch exactly one actual PEG call. False repeated-wrapper, whitespace-second-wrapper, intervening-text, and malformed-second-wrapper cases reject in both full GBNF and PEG; true accepts valid inner multi-calls and repeated wrappers. Wrong types, missing required arguments, broken JSON, and incomplete JSON still fail full native GBNF.

Important limit: PEG alone accepts some schema-invalid/incomplete inputs. The fixture requires native GBNF rejection for these, not PEG schema enforcement. An independent verification subagent checked the forbidden-sequence rows explicitly rather than assuming all negative cases fail PEG. Native tests exercise post-trigger grammar stacks and actual PEG parsing, not tokenizer-driven sampling, lazy-trigger activation, HTTP, or model generation.

Raw new evidence: `.cache/grammar-commands-v2.log`; `.cache/grammar-{baseline-original,rejected-v1-original,candidate-original,candidate-extended}-v2/`, each containing `regression.log`, `parser.log`, and four actual `generated-*.gbnf` files. Baseline and V1 test executables are separately retained as `.cache/grammar-baseline-v2.bin` and `.cache/grammar-rejected-v1-v2.bin`. Old fixtures, scripts, logs, rejected patch, source manifests, and all 16 artifacts listed in `sources.json` retain their original hashes.

### Separate server build and configuration

Only after both V2 matrices passed, `buildServerV2.sh` configured the standard upstream CMake source root and built the standard `llama-server` target in fresh `.cache/server-build-v2/`. Source is `.cache/grammar-source-v2/`, not the V1 source directory. All 4071 files were compared with pristine upstream; only `common/chat-auto-parser-generator.cpp` differs, exactly by V2. `.cache/sourceTreeV2.json` records the full new source tree; `sourcesV2.json` hashes this manifest, source archive, patch, source file, build configuration, commands, tests, logs, configuration, and binary. No old hardlink, binary, or cache object was overwritten or reused as an output. All large source/build assets remain in the ignored cache.

CMake: existing project-local portable **3.31.6**, no install. Build: Release, `BUILD_SHARED_LIBS=OFF`, common/tools/server enabled; tests/examples/app/UI disabled; CUDA/HIP/Vulkan/Metal/SYCL/OpenCL disabled; `GGML_NATIVE=OFF`, `GGML_CCACHE=OFF`; `--target llama-server -j2`; every configure/build step bounded by `timeout 600s`. Explicit derivative build identity is `12125`, `7d516e25-single-call-v2`, avoiding a misleading parent-checkout git identity. Compiler: GNU 16.2.1, Linux x86_64. Standard CPU build enables AVX/AVX2/FMA/BMI2/F16C; no dynamic CPU variants. llama/common/ggml are static, but normal system runtime/OpenMP/OpenSSL libraries are dynamic. Performance equivalence to the old official multi-variant binary is not established.

Entry commands from the repository root were `bash experiments/memory/agentRuntime7bSingleCall/grammarCheckV2.sh`, then `bash experiments/memory/agentRuntime7bSingleCall/buildServerV2.sh`; complete expanded configure/build/run commands are in `.cache/grammar-commands-v2.log` and `.cache/server-commands-v2.log`. Three grammar builds and one server build completed. No native compilation failure occurred in this continuation. Expected baseline/V1 functional failures are recorded, not suppressed. Upstream deprecation warnings and the archive-without-git CMake warning remain in the logs; explicit server build identity is verified in generated `common/build-info.cpp` without executing the server.

New server binary: `.cache/server-build-v2/bin/llama-server`, **22,421,720 bytes**, SHA-256 `661f12ecfacbf267f444937ecb03dfddfd61edaba5ec59e30815d679e5156fd9`. It has one filesystem link. V2 patch SHA-256: `ff45f42a6b0698956072ef0bccd66ab7da9cc626379856905d768e4034a534e0`. Source/archive commit remains `7d516e25ead4653169236b3f90d13f7bd8629724`, archive SHA-256 `6cf4fec3fdc5477b3aa5e053bec4144708c70a8e2c47ebe1f6d482ccdd58946b`.

Before writing configuration, reread full installed Pi 1.5.0 `models.md`, `models-configuration.md`, and relevant full `configuration.md`, `security.md`, `llama-cpp.md`, and `settings.md`. `models.json` uses native OpenAI-compatible sampling defaults: `{"temperature":0,"seed":42,"parallel_tool_calls":false}`. No extension, global model registration, or installed setting was added. Provider ID: `memory-local-7b-single-call-v2`; model/alias: `qwen2.5-7b-single-call-v2`; label: `Local Qwen2.5 7B Single-call V2 (grammar-only verified)`; localhost port **18084**. These identifiers do not claim preflight or readiness.

Compared effective settings with `../agentRuntime7B/server.sh` and `models.json`: same read-only official two-shard Qwen2.5-7B-Instruct Q4_K_M weights; CPU layers 0; threads 4; batch threads 4; context 8192; slots 1; cap 1024; temperature 0; seed 42; Jinja; reasoning off; no UI; verbose. Only derivative identifiers, port/CORS, binary location, and requested native `parallel_tool_calls:false` differ. `--parallel 1` still means server slots, not the API flag. Neither shard was downloaded, copied, or modified. Their hashes and sizes are in `sourcesV2.json`, matching the original snapshot.

`server.sh` is foreground-only, refuses an occupied port, and checks `runtimeV2.sha256` before execution. That manifest binds the binary, patch, `sourcesV2.json`, model configuration, and launcher. It is a local provenance consistency check, not a signature or hostile-tamper boundary. The server was **never executed, including --help/--version**. No port was bound by this task.

### Integrity, checks, and handoff

`originalBeforeV2.json` and `originalAfterV2.json` independently hash the same 88 original runtime files as `originalBefore.json`: **88 matched, zero changed**, including both weights and all original binaries/libraries. An independent verification subagent repeated that check and checked all 16 retained V1 manifest artifacts. No expected 24-case facts or answer fields appear in the generic patch, configuration, or native fixtures.

`bash -n` passes for all four shell scripts. Root `matis check -f . --format json` and `matis report -f . --format json` exit 0; zero findings and zero parse errors. New logs are `.cache/rootMatis{Check,Report}V2.{json,stderr}`. Matis does not parse owned C++; manual checks cover the 224-line V2 test and the changed 46-line production function in its 480-line source file. All new functions are below 100 lines; nesting is at most 3; useful blank lines remain. The immutable 144-line original fixture is retained as evidence, not reused as the new nested runner. Verification details: `.cache/verification-v2.json` and `.cache/verification-v2-supplement.json`.

Binary and metadata are prepared for **parent source/unit/metadata review only**, not runtime acceptance. The parent must also fingerprint `singleCallV2.patch`, `sourcesV2.json`, `runtimeV2.sha256`, and build provenance: the root experiment's existing fingerprint only covers its declared binary, weight, and configuration inputs. No harness change was made. Parent review and a later approved metadata/source commit must precede a NEW actual 24-label trial. This step does not authorize that trial, preflight, server startup, model load, or inference, and does not establish runtime usefulness or repair the prior budget-invalid result.

Final independent manifest check: `.cache/finalManifestVerificationV2.json` records 5/5 runtime checksums, 50/50 V2 artifact hashes, 16/16 retained artifact hashes, 88/88 original runtime hashes against all four snapshots, four shell syntax checks, and ignored cache paths. The check executed no launcher or native binary. The report itself is intentionally outside the runtime manifest so this handoff note does not change the binary/configuration fingerprint.
