#!/usr/bin/env bash
set -euo pipefail
version=$(node -p 'JSON.parse(require("fs").readFileSync("package.json", "utf8")).devDependencies.electron')
filename="electron-v${version}-linux-x64.zip"
cache_key=$(printf '%s' "https://github.com/electron/electron/releases/download/v${version}" | sha256sum | cut -d ' ' -f 1)
cache_dir="$HOME/.cache/electron/$cache_key"
mkdir -p "$cache_dir"
asset_id=$(gh api "repos/electron/electron/releases/tags/v${version}" --jq ".assets[] | select(.name == \"$filename\") | .id")
gh api -H 'Accept: application/octet-stream' "repos/electron/electron/releases/assets/$asset_id" > "$cache_dir/$filename"
