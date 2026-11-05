#!/usr/bin/env bash
set -euo pipefail
runtime="$(cd -- "$(dirname -- "$0")" && pwd)"
piBin=/home/leon/.local/share/mise/installs/pi/1.5.0/pi/pi
source "$runtime/environment.sh"
export HOME="$runtime/.cache/home" XDG_CACHE_HOME="$runtime/.cache/xdg"
cd -- "$runtime/.cache/workspace"
# Preserve application-supplied --session; only the smoke uses --no-session.
exec "$piBin" --offline --no-approve --no-extensions --no-mcp \
  --no-skills --no-prompt-templates --no-themes --no-context-files \
  --provider memory-local-7b --model qwen2.5-7b-local --thinking off "$@"
