#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

case "${1:-}" in
  package|publish)
    : "${RELEASE_VERSION:?RELEASE_VERSION is required}"
    RELEASE_CHANNEL="${RELEASE_CHANNEL:-stable}"
    case "$RELEASE_CHANNEL:$RELEASE_VERSION" in
      stable:*) [[ "$RELEASE_VERSION" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] ;;
      nightly:*) [[ "$RELEASE_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+-nightly\.[0-9]+\.[0-9]+\.[0-9]+$ ]] ;;
      *) exit 1 ;;
    esac
    ;;
esac

case "${1:-}" in
  extract)
    mapfile -t archives < <(find out/make -type f -name '*.zip')
    test "${#archives[@]}" -eq 1
    unzip -q "${archives[0]}" -d ci-application
    mapfile -t bundles < <(find ci-application -type f -path '*/resources/app.asar')
    test "${#bundles[@]}" -eq 1
    npx --no-install asar extract "${bundles[0]}" ci-source
    tar -czf compiled-app.tar.gz -C ci-source dist
    ;;
  package)
    : "${RUNNER_OS:?RUNNER_OS is required}"

    if [[ "$RUNNER_OS" == Linux ]]; then
      sudo apt-get update
      sudo apt-get install -y fakeroot dpkg
    fi
    npm ci

    tar -xzf compiled-app.tar.gz
    rm compiled-app.tar.gz
    npm version "$RELEASE_VERSION" --no-git-tag-version --ignore-scripts --allow-same-version
    node --input-type=module <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs';

for (const path of ['package.json', 'dist/piPackage/package.json']) {
  const pkg = JSON.parse(readFileSync(path, 'utf8'));
  pkg.version = process.env.RELEASE_VERSION;
  if (path === 'package.json' && process.env.RELEASE_CHANNEL === 'nightly') {
    pkg.name = 'pi-bot-nightly';
    pkg.productName = 'Pi Bot Nightly';
  }
  writeFileSync(path, JSON.stringify(pkg));
}
NODE
    npx --no-install electron-forge make

    ;;
  publish)
    : "${RELEASE_REF:?RELEASE_REF is required}"
    mkdir release-assets
    : > SHA256SUMS

    find artifacts -type f \( -name '*.deb' -o -name '*.zip' \) | while IFS= read -r file; do
      filename="$(basename "$file")"
      filename="${filename// /.}"
      [[ "$filename" =~ ^[a-zA-Z0-9._-]+$ ]]
      test ! -e "release-assets/$filename"
      cp "$file" "release-assets/$filename"
      (cd release-assets && sha256sum "$filename") >> SHA256SUMS
    done

    test -s SHA256SUMS
    flags=(--draft --generate-notes --target "$RELEASE_REF" --title "v$RELEASE_VERSION")
    latest=true
    if [[ "$RELEASE_CHANNEL" == nightly ]]; then
      flags+=(--prerelease)
      latest=false
    fi
    gh release create "v$RELEASE_VERSION" "${flags[@]}"
    gh release upload "v$RELEASE_VERSION" release-assets/* SHA256SUMS
    gh release edit "v$RELEASE_VERSION" --draft=false --latest="$latest"
    ;;
  *)
    echo "Usage: bash scripts/release.sh {extract|package|publish}" >&2
    exit 1
    ;;
esac
