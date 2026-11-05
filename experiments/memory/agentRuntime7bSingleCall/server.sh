#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
# Bind this launcher to the reviewed binary, source manifest, patch, and model configuration.
sha256sum --check --status runtimeV2.sha256 || { echo 'V2 provenance mismatch; refusing startup.' >&2; exit 1; }
if [[ -n "$(ss -H -ltn 'sport = :18084')" ]]; then
  echo 'Port 18084 is occupied; refusing to attach or replace its owner.' >&2
  exit 1
fi
# Foreground only: the caller owns this PID and its lifetime. No extra arguments override these settings.
exec .cache/server-build-v2/bin/llama-server \
  --model ../agentRuntime7B/.cache/qwen2.5-7b-instruct-q4_k_m-00001-of-00002.gguf \
  --alias qwen2.5-7b-single-call-v2 --host 127.0.0.1 --port 18084 --n-gpu-layers 0 \
  --api-key local-only-no-secret --cors-origins http://127.0.0.1:18084 \
  --threads 4 --threads-batch 4 --ctx-size 8192 --parallel 1 --predict 1024 \
  --temp 0 --seed 42 --jinja --reasoning off --no-ui --verbose
