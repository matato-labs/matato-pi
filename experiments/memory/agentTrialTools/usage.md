# Experimental bot memory tools

Load `experiments/memory/agentTrialTools/extension.ts` as an explicit Pi extension. Host packages `@earendil-works/pi-coding-agent` and `typebox` come from installed Pi. The core uses Node's built-in SQLite under Node 22.19+ and Bun's built-in SQLite under standalone Pi. It uses the existing `experiments/memory` embedding dependencies/cache. `runtimeCompat.mjs` reuses existing retrieval math under Node; standalone Pi needs exact fallback copies because the existing retrieval module eagerly imports unsupported `node:sqlite`.

The trusted launcher must set all four variables before loading the extension:

```sh
MATATO_PI_AGENT_ID=bot-123 \
MEMORY_TRIAL_BACKEND=fts \
MEMORY_TRIAL_NAMESPACE=synthetic-run-001 \
MEMORY_TRIAL_ROOT=/absolute/path/to/isolated-memory-trials \
pi --extension ./experiments/memory/agentTrialTools/extension.ts
```

`MATATO_PI_AGENT_ID` is the actual app bot identity. `MEMORY_TRIAL_BACKEND` accepts `file`, `fts`, or `vector`. Namespace and bot identity accept 1–128 ASCII letters, digits, underscores and hyphens, starting with a letter or digit. The root must be absolute, non-root, without traversal or symlink components. It must be a dedicated experimental directory, never the app database directory.

The tool schemas are identical for every backend:

```ts
memoryWrite({ id: 'release-policy', text: 'Synthetic release policy.', scope: 'private' })
memorySearch({ query: 'release policy' })
memoryDelete({ id: 'release-policy' })
```

Write defaults to `private`. Explicit `global` writes are for user-authorized sharing only. The extension does not independently verify user consent. The tools have no owner/bot selector. Writes and results record author, scope, creation time and update time. Updating or deleting another author's global record fails. Global ids are unique across authors; private ids are unique within one bot. Use distinct ids for private and global memories: delete checks private first, then global, and removes one record. A missing id returns `deleted: false`.

Storage layout:

```text
<root>/<namespace>/<backend>/private/<bot-id>/
<root>/<namespace>/<backend>/global/
```

File storage uses one atomic JSON file per memory. Search reads and returns every authorized memory, including irrelevant records, with no score or truncation. This deliberately measures the full-read baseline's context cost. Per-record directory locks reject concurrent mutations explicitly; a crashed writer can leave a `.lock` directory requiring manual cleanup when no writers run.

FTS uses separate SQLite FTS5 indexes for each bot and global scope. It queries only the caller's private index and the global index with an OR expression over the existing `terms()` tokens. It retrieves all matching candidates, then scores by the number of distinct query terms also present in the memory text. It returns the best five. This is lexical overlap scoring, **not BM25**. There are no shared corpus statistics, so adding another bot's private memories cannot affect the caller's scores or ranking. FTS5's default tokenizer supplies candidate matching; the existing Unicode `terms()` function supplies exact lexical overlap. Ties use scope then id.

Vector storage uses the same separate SQLite scope files. It lazily loads the existing q8 CPU MiniLM (`Xenova/all-MiniLM-L6-v2`) only on the first write/search, embeds on write, persists vectors and uses the existing cosine function to scan all authorized records. It returns the best five, with no similarity threshold. Ties use scope then id. Under Node it calls the existing loader directly. Standalone Pi's embedded Bun cannot load the native dependency tree, so it starts one persistent local `node` worker over stdio; that worker calls the same existing loader. `node` must be on the trusted launcher's PATH. There are no sockets or services. Model startup and stdio overhead therefore belong to the standalone Pi vector timing. Shutdown reaps the worker. Each worker request has a 120-second timeout. The extension forces `MEMORY_OFFLINE=1` before loading; the existing loader disables remote models and uses local-files-only. Missing cache assets fail rather than download. This variable remains forced for the process. File and FTS do not load MiniLM.

The tool boundary isolates reads, mutation and ranking. It is not an OS sandbox: bots with arbitrary shell/file tools and the same OS account can inspect or change local files, environment variables, or other bots' storage. Symlink checks reject accidental unsafe paths but cannot defend against hostile concurrent filesystem replacement. Keep the wrapper and storage directory trusted. All tests use synthetic memory text and temporary directories.

```sh
node --test experiments/memory/agentTrialTools/memoryCore.test.mjs
```

`verificationPi.mjs` is a test-only Pi extension that registers the actual tools, checks parameter/output schemas, and performs synthetic CRUD without a chat model. Load it instead of `extension.ts` with isolated `PI_CODING_AGENT_DIR`, the four memory variables above, and `--offline --no-extensions --no-mcp --no-skills --no-prompt-templates --no-themes --no-context-files --no-session --no-builtin-tools --mode rpc`. It reports `PI_MEMORY_VERIFICATION_PASS` on success and shuts down.

Tests cover private/global ownership, foreign-private exclusion, rank invariance after foreign writes, provenance, persistence, update/delete, bounded results, invalid inputs and a real offline cached MiniLM round trip. Fake embeddings isolate storage/ranking tests from model behavior; separate real-model tests check direct cache integration and the persistent Node bridge. Bridge tests also check request failure recovery, missing Node, and shutdown with pending work.

## Verification evidence

Delegated verification on Node `v26.12.0` passed **11/11** tests with the command above. Installed Pi `1.2.0` emitted `PI_MEMORY_VERIFICATION_PASS` for all three backends, with valid parameter/output schemas and synthetic private/global CRUD. It also checked compatibility math and update behavior. Worker cleanup was checked: the worker was reaped after disposal, and no worker remained after Pi checks. Evidence logs from this machine: `/tmp/memory-fourth-node-expanded.log` and `/tmp/memory-fourth-pi-ON2Zoc/`.

Check the PASS marker, not exit status alone: installed Pi can exit 0 after the verification extension reports failure. No chat model was called, and no assets were downloaded. The 120-second request timeout and five-second forced-kill escalation were not exercised. These checks do not establish task quality or retrieval quality on real user data.
