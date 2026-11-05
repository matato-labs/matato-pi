#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
mkdir -p .cache

# URLs and digests were resolved from the public release/model APIs, not guessed.
fetch() {
  local url="$1" path="$2" digest="$3"
  if ! printf '%s  %s\n' "$digest" "$path" | sha256sum --check --status; then
    curl --fail --location --retry 2 --connect-timeout 20 --max-time 900 "$url" -o "$path.part"
    printf '%s  %s\n' "$digest" "$path.part" | sha256sum --check
    mv -- "$path.part" "$path"
  fi
}

fetch 'https://github.com/ggml-org/llama.cpp/releases/download/b12125/llama-b12125-bin-ubuntu-x64.tar.gz' \
  .cache/llama.tar.gz d23ae67c28cdae4b1fa5a4687442c787d0ef0e89d93512056e353b10495251ae
fetch 'https://huggingface.co/Qwen/Qwen3-1.7B-GGUF/resolve/90862c4b9d2787eaed51d12237eafdfe7c5f6077/Qwen3-1.7B-Q8_0.gguf' \
  .cache/Qwen3-1.7B-Q8_0.gguf 061b54daade076b5d3362dac252678d17da8c68f07560be70818cace6590cb1a

tar -xzf .cache/llama.tar.gz -C .cache
.cache/llama-b12125/llama-server --version
mkdir -p .cache/piAgent .cache/workspace .cache/home .cache/xdg
cp models.json .cache/piAgent/models.json
printf '%s\n' '{"compaction":{"enabled":false},"retry":{"enabled":false}}' > .cache/piAgent/settings.json
