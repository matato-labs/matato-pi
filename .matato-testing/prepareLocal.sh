#!/usr/bin/env bash
# Run on the Docker host. Never give the replay container network access.
set -euo pipefail

container=${1:?Usage: prepareLocal.sh CONTAINER_ID}
cd "$(dirname "$0")/.."
image=$(docker inspect --type container --format '{{.Image}}' "$container")
read -r key _ < <(sha256sum package-lock.json)
bundle=$(mktemp)
trap 'rm -f -- "$bundle"' EXIT

# Use the guest image so native packages match its Node version, libc, and CPU.
tar -cf - package.json package-lock.json |
  docker run --rm -i --entrypoint bash "$image" -eo pipefail -c '
    cd "$(mktemp -d)"
    tar -xf -
    npm ci --ignore-scripts --no-audit --no-fund >&2
    tar -cf - node_modules | gzip -1
  ' > "$bundle"

docker exec -i "$container" bash -ec '
  dir="$HOME/.cache/matato-pi-replay"
  mkdir -p "$dir"
  tmp=$(mktemp "$dir/.upload.XXXXXXXX")
  trap '\''rm -f -- "$tmp"'\'' EXIT
  cp /dev/stdin "$tmp"
  mv -f -- "$tmp" "$dir/$1.tar.gz"
' -- "$key" < "$bundle"
echo "Prepared Matato Pi replay dependencies in $container."
