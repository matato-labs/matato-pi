#!/usr/bin/env bash
# Source this file before launching the application with its normal Pi --session arguments.
agentRuntimeNext="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
export PI_CODING_AGENT_DIR="$agentRuntimeNext/.cache/piAgent"
export PI_CODING_AGENT_SESSION_DIR="$agentRuntimeNext/.cache/sessions"
export PI_OFFLINE=1 PI_SKIP_VERSION_CHECK=1 PI_TELEMETRY=0
unset agentRuntimeNext
