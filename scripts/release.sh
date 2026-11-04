#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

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
    : "${RELEASE_VERSION:?RELEASE_VERSION is required}"
    : "${RUNNER_OS:?RUNNER_OS is required}"

    if [[ "$RUNNER_OS" == Linux ]]; then
      sudo apt-get update
      sudo apt-get install -y fakeroot dpkg
    fi
    npm ci

    tar -xzf compiled-app.tar.gz
    rm compiled-app.tar.gz
    npm version "$RELEASE_VERSION" --no-git-tag-version --ignore-scripts --allow-same-version
    node --input-type=module -e "import fs from 'node:fs'; const path = 'dist/piPackage/package.json'; const pkg = JSON.parse(fs.readFileSync(path, 'utf8')); pkg.version = process.env.RELEASE_VERSION; fs.writeFileSync(path, JSON.stringify(pkg));"
    npx --no-install electron-forge make

    ;;
  publish)
    : "${RELEASE_TAG:?RELEASE_TAG is required}"
    : "${RELEASE_REF:?RELEASE_REF is required}"
    case "${RELEASE_CHANNEL:-}:$RELEASE_TAG" in
      stable:*) [[ "$RELEASE_TAG" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] ;;
      prerelease:*) [[ "$RELEASE_TAG" =~ ^build-[a-f0-9]{40}$ ]] ;;
      *) exit 1 ;;
    esac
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
    flags=(--draft --generate-notes --target "$RELEASE_REF" --title "$RELEASE_TAG")
    latest=true
    if [[ "$RELEASE_CHANNEL" == prerelease ]]; then
      flags+=(--prerelease)
      latest=false
    fi
    gh release create "$RELEASE_TAG" "${flags[@]}"
    gh release upload "$RELEASE_TAG" release-assets/* SHA256SUMS
    gh release edit "$RELEASE_TAG" --draft=false --latest="$latest"
    ;;
  *)
    echo "Usage: bash scripts/release.sh {extract|package|publish}" >&2
    exit 1
    ;;
esac
