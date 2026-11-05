#!/usr/bin/env bash
# Source before the application launches Pi with its normal --session argument.
agentRuntime7B="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
export PI_CODING_AGENT_DIR="$agentRuntime7B/.cache/piAgent"
export PI_CODING_AGENT_SESSION_DIR="$agentRuntime7B/.cache/sessions"
export PI_OFFLINE=1 PI_SKIP_VERSION_CHECK=1 PI_TELEMETRY=0
unset agentRuntime7B
