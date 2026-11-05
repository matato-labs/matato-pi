#!/usr/bin/env bash
set -euo pipefail
runtime="$(cd -- "$(dirname -- "$0")" && pwd)"
# Fixed Pi version; no global install or user configuration changes.
piBin=/home/leon/.local/share/mise/installs/pi/1.5.0/pi/pi
source "$runtime/environment.sh"
export HOME="$runtime/.cache/home" XDG_CACHE_HOME="$runtime/.cache/xdg"
export PI_OFFLINE=1 PI_SKIP_VERSION_CHECK=1 PI_TELEMETRY=0
cd -- "$runtime/.cache/workspace"
# Do not add --no-session: the application supplies its own --session.
exec "$piBin" --offline --no-approve --no-extensions --no-mcp \
  --no-skills --no-prompt-templates --no-themes --no-context-files \
  --provider memory-local-next --model qwen3-4b-instruct-2507-local --thinking off "$@"
