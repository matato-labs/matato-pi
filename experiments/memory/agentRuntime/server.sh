#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
# Foreground only: the caller owns this PID and its lifetime.
exec .cache/llama-b12125/llama-server \
  --model .cache/Qwen3-1.7B-Q8_0.gguf --alias qwen3-1.7b-local \
  --host 127.0.0.1 --port 18081 --n-gpu-layers 0 \
  --api-key local-only-no-secret --cors-origins http://127.0.0.1:18081 \
  --threads 4 --threads-batch 4 --ctx-size 8192 --parallel 1 --predict 512 \
  --jinja --reasoning off --no-ui
