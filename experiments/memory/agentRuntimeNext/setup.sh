#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
mkdir -p .cache/piAgent .cache/workspace .cache/home .cache/xdg .cache/sessions
# Reuse the existing pinned runtime without modifying its files.
printf '%s  %s\n' d23ae67c28cdae4b1fa5a4687442c787d0ef0e89d93512056e353b10495251ae ../agentRuntime/.cache/llama.tar.gz | sha256sum --check --status
printf '%s  %s\n' 46b978511143ab11687741c457d5f383a8b374de97974e252daf21255df214d7 ../agentRuntime/.cache/llama-b12125/llama-server | sha256sum --check --status
../agentRuntime/.cache/llama-b12125/llama-server --version
model=.cache/Qwen3-4B-Instruct-2507-Q8_0.gguf
digest=391c1e410fd9f4cf2de2b510273b56a84c19ce18f4fa3bfb3774031dac4ef068
if ! printf '%s  %s\n' "$digest" "$model" | sha256sum --check --status 2>/dev/null; then
  curl --fail --location --retry 2 --connect-timeout 20 --max-time 900 \
    'https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/a06e946bb6b655725eafa393f4a9745d460374c9/Qwen3-4B-Instruct-2507-Q8_0.gguf' -o "$model.part"
  printf '%s  %s\n' "$digest" "$model.part" | sha256sum --check
  mv -- "$model.part" "$model"
fi
cp models.json .cache/piAgent/models.json
printf '%s\n' '{"compaction":{"enabled":false},"retry":{"enabled":false}}' > .cache/piAgent/settings.json
