#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
case "${1:-}" in default|generic) label="$1" ;; *) exit 2 ;; esac
if [[ -n "$(ss -H -ltn 'sport = :18082')" ]]; then
  echo 'Port 18082 is occupied; refusing to attach or replace its owner.' >&2
  exit 1
fi
# Foreground only: the caller owns this PID and its lifetime.
exec ../agentRuntime/.cache/llama-b12125/llama-server \
  --model .cache/Qwen3-4B-Instruct-2507-Q8_0.gguf --alias qwen3-4b-instruct-2507-local \
  --host 127.0.0.1 --port 18082 --n-gpu-layers 0 \
  --api-key local-only-no-secret --cors-origins http://127.0.0.1:18082 \
  --threads 4 --threads-batch 4 --ctx-size 8192 --parallel 1 --predict 1024 \
  --temp 0 --jinja --reasoning off --no-ui \
  --log-prompts-dir ".cache/round2-$label-prompts"
