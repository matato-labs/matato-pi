#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
if [[ -n "$(ss -H -ltn 'sport = :18083')" ]]; then
  echo 'Port 18083 is occupied; refusing to attach or replace its owner.' >&2
  exit 1
fi
# Foreground only: the caller owns this PID and its lifetime.
exec ../agentRuntime/.cache/llama-b12125/llama-server \
  --model .cache/qwen2.5-7b-instruct-q4_k_m-00001-of-00002.gguf --alias qwen2.5-7b-local \
  --host 127.0.0.1 --port 18083 --n-gpu-layers 0 \
  --api-key local-only-no-secret --cors-origins http://127.0.0.1:18083 \
  --threads 4 --threads-batch 4 --ctx-size 8192 --parallel 1 --predict 1024 \
  --temp 0 --seed 42 --jinja --reasoning off --no-ui --verbose
