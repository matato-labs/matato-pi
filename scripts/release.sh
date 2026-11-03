#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

case "${1:-}" in
  extract)
    mapfile -t archives < <(find ci-artifact -type f -name '*.zip')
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

    if [[ "$RUNNER_OS" == Linux ]]; then
      # Permit Chromium's user-namespace sandbox on the ephemeral runner.
      sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
      xvfb-run -a npm run test:electron
    else
      npm run test:electron
    fi
    ;;
  publish)
    : "${RELEASE_VERSION:?RELEASE_VERSION is required}"
    : > SHA256SUMS

    find artifacts -type f \( -name '*.deb' -o -name '*.zip' \) | while IFS= read -r file; do
      gh release upload "v$RELEASE_VERSION" "$file" --clobber
      (cd "$(dirname "$file")" && sha256sum "$(basename "$file")") >> SHA256SUMS
    done

    test -s SHA256SUMS
    gh release upload "v$RELEASE_VERSION" SHA256SUMS --clobber
    gh release edit "v$RELEASE_VERSION" --draft=false
    ;;
  *)
    echo "Usage: bash scripts/release.sh {extract|package|publish}" >&2
    exit 1
    ;;
esac
