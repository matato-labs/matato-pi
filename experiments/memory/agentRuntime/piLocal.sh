#!/usr/bin/env bash
set -euo pipefail
runtime="$(cd -- "$(dirname -- "$0")" && pwd)"
piBin="$(command -v pi)"
export PI_CODING_AGENT_DIR="$runtime/.cache/piAgent"
export PI_CODING_AGENT_SESSION_DIR="$runtime/.cache/sessions"
export HOME="$runtime/.cache/home"
export XDG_CACHE_HOME="$runtime/.cache/xdg"
export PI_OFFLINE=1 PI_SKIP_VERSION_CHECK=1 PI_TELEMETRY=0
cd -- "$runtime/.cache/workspace"
# Project trust, context, resources, and inherited user credentials stay disabled.
exec "$piBin" --offline --no-approve --no-extensions --no-mcp \
  --no-skills --no-prompt-templates --no-themes --no-context-files \
  --provider memory-local --model qwen3-1.7b-local --thinking off \
  --no-session --tools read "$@"
