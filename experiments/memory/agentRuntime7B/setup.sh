#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
mkdir -p .cache/{piAgent,workspace,home,xdg,sessions,prompts}
printf '%s  %s\n' d23ae67c28cdae4b1fa5a4687442c787d0ef0e89d93512056e353b10495251ae ../agentRuntime/.cache/llama.tar.gz | sha256sum --check --status
printf '%s  %s\n' 46b978511143ab11687741c457d5f383a8b374de97974e252daf21255df214d7 ../agentRuntime/.cache/llama-b12125/llama-server | sha256sum --check --status
../agentRuntime/.cache/llama-b12125/llama-server --version
revision=bb5d59e06d9551d752d08b292a50eb208b07ab1f
fetchShard() {
  local name="$1" digest="$2" bytes="$3" target=".cache/$1"
  if ! printf '%s  %s\n' "$digest" "$target" | sha256sum --check --status 2>/dev/null; then
    curl --fail --location --retry 2 --connect-timeout 20 --max-time 900 \
      "https://huggingface.co/Qwen/Qwen2.5-7B-Instruct-GGUF/resolve/$revision/$name" -o "$target.part"
    test "$(stat -c %s "$target.part")" = "$bytes"
    printf '%s  %s\n' "$digest" "$target.part" | sha256sum --check
    mv -- "$target.part" "$target"
  fi
}
fetchShard qwen2.5-7b-instruct-q4_k_m-00001-of-00002.gguf dfce12e3862a5283ccfb88221b48480e58745165de856439950d0f22590580db 3993201344
fetchShard qwen2.5-7b-instruct-q4_k_m-00002-of-00002.gguf 539cf93f78e887edea1c04e2d7d8cdaca9d01dae9c9025bcb8accbe29df3d72a 689872288
cp models.json .cache/piAgent/models.json
printf '%s\n' '{"compaction":{"enabled":false},"retry":{"enabled":false}}' > .cache/piAgent/settings.json
