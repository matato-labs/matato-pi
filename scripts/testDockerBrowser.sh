#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
profile=$(mktemp -d -t matato-browser.XXXXXXXXXX)
suffix=${profile##*.}
export COMPOSE_PROJECT_NAME="matato-browser-${suffix,,}"
export MATATO_SERVER_IMAGE="$COMPOSE_PROJECT_NAME:ci"
export MATATO_DATA_DIR="$profile/data" MATATO_PI_DIR="$profile/pi"
export MATATO_UID="$(id -u)" MATATO_GID="$(id -g)"
compose=(docker compose -f compose.yaml -f tests/browser/compose.ci.yaml)

cleanup() {
  if (( $? != 0 )); then "${compose[@]}" logs --no-color; fi
  "${compose[@]}" down --volumes --rmi all
  rm -rf -- "$profile"
}
trap cleanup EXIT

mkdir -m 700 "$MATATO_DATA_DIR" "$MATATO_PI_DIR"
(umask 077; printf 'matato-pi:docker-profile-v1\n' > "$MATATO_DATA_DIR.lock")
"${compose[@]}" build server browser-test
"${compose[@]}" up --wait --wait-timeout 90 server

# Give the test sole ownership of the server's control-network alias.
"${compose[@]}" stop server
"${compose[@]}" run --rm --use-aliases browser-test
