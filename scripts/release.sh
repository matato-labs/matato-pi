#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "$*" >&2; exit 1; }

help() {
  cat <<'HELP'
Usage: bash scripts/release.sh version
       bash scripts/release.sh build <ubuntu|arch|macos> <version>
       bash scripts/release.sh publish <version>

Build on the matching OS and native architecture. Use the same architecture
for Ubuntu and Arch. Ubuntu builds require dpkg-deb; Arch requires makepkg
(run without root); macOS requires zip. All builds require Node 24+, npm, Git
and the native build tools needed by Electron and better-sqlite3.
version uses Conventional Commits and stable tags on main (fetch tags first).
It prints the next semantic version, or fails when no release is needed.
build installs locked dependencies and stamps a temporary tracked-source copy.
Outputs: artifacts/matato-pi-<version>-ubuntu.deb, -arch.pkg.tar.zst, -macos.zip.
Linux packages install the desktop runtime, CLI and application launcher.
macOS zip contains Matato Pi.app. Packages are unsigned.
Collect all three packages in artifacts/ on one machine before publish.
publish requires gh authentication and a pushed source commit. It creates or
resumes a draft v<version>, checks the exact remote asset set, then publishes.
No GitHub Actions runs or intermediate artifact uploads are used.
HELP
}

validate_version() {
  [[ $1 =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || fail 'Expected stable major.minor.patch version'
}

build() {
  local platform=$1 version=$2 host stage package output arch
  host=$(uname -s)
  case "$platform:$host" in
    ubuntu:Linux|arch:Linux)
      [[ -r /etc/os-release ]] || fail 'Missing /etc/os-release'
      . /etc/os-release
      [[ $ID == "$platform" || " ${ID_LIKE:-} " == *" $platform "* ]] || fail "Build $platform on $platform, not $ID"
      ;;
    macos:Darwin) ;;
    *) fail "Build $platform on its matching OS" ;;
  esac
  stage=$(mktemp -d)
  trap "rm -rf '$stage'" EXIT
  mkdir -p "$stage/source" artifacts
  git ls-files -z | tar --null -T - -cf - | tar -xf - -C "$stage/source"
  (
    cd "$stage/source"
    npm ci >&2
    npm ci --ignore-scripts --prefix pi-package >&2
    npm version "$version" --no-git-tag-version --ignore-scripts --allow-same-version >&2
    npm run package >&2
  )
  if [[ $platform == macos ]]; then
    local bundles=()
    while IFS= read -r -d '' bundle; do bundles+=("$bundle"); done < <(find "$stage/source/out" -maxdepth 2 -type d -name '*.app' -print0)
    [[ ${#bundles[@]} == 1 ]] || fail 'Expected one macOS application bundle'
    (cd "$(dirname "${bundles[0]}")" && zip -qry "$stage/matato-pi.zip" "$(basename "${bundles[0]}")")
    mv "$stage/matato-pi.zip" "artifacts/matato-pi-$version-macos.zip"
    return
  fi
  local bundles=()
  while IFS= read -r -d '' bundle; do bundles+=("$bundle"); done < <(find "$stage/source/out" -mindepth 1 -maxdepth 1 -type d -name '*-linux-*' -print0)
  [[ ${#bundles[@]} == 1 ]] || fail 'Expected one Linux application bundle'
  [[ -x ${bundles[0]}/matatoPi.bin && -x ${bundles[0]}/resources/launcher.sh ]] || fail 'Missing desktop runtime or launcher'
  package="$stage/root"
  mkdir -p "$package/usr/"{bin,lib/matato-pi,share/applications}
  cp -a "${bundles[0]}/." "$package/usr/lib/matato-pi/"
  # Electron needs the root-owned helper when the host restricts user namespaces.
  chmod 4755 "$package/usr/lib/matato-pi/chrome-sandbox"
  ln -s /usr/lib/matato-pi/matatoPi "$package/usr/bin/matato-pi"
  cp scripts/matatoPi.desktop "$package/usr/share/applications/"
  if [[ $platform == ubuntu ]]; then
    case $(uname -m) in
      x86_64) arch=amd64 ;;
      aarch64|arm64) arch=arm64 ;;
      *) fail 'Unsupported Ubuntu architecture' ;;
    esac
    mkdir -p "$package/DEBIAN"
    printf 'Package: matato-pi\nVersion: %s\nArchitecture: %s\nMaintainer: Leon Felipe Cordero\nDepends: libc6, libnss3, libatk1.0-0, libatk-bridge2.0-0, libdrm2, libxkbcommon0, libxcomposite1, libxdamage1, libxfixes3, libxrandr2, libgbm1, libasound2t64 | libasound2, libgtk-3-0, libsecret-1-0\nDescription: Matato Pi desktop and backend\n' "$version" "$arch" > "$package/DEBIAN/control"
    output="matato-pi-$version-ubuntu.deb"
    dpkg-deb --root-owner-group --build "$package" "$stage/$output" >&2
  else
    cat > "$stage/PKGBUILD" <<PKGBUILD
pkgname=matato-pi
pkgver=$version
pkgrel=1
pkgdesc='Matato Pi desktop and backend'
arch=('$(uname -m)')
license=('LicenseRef-Proprietary')
depends=('glibc' 'nss' 'atk' 'at-spi2-core' 'libdrm' 'libxkbcommon' 'libxcomposite' 'libxdamage' 'libxfixes' 'libxrandr' 'mesa' 'alsa-lib' 'gtk3' 'libsecret')
options=('!strip' '!debug')
package() { cp -a "\$startdir/root/usr" "\$pkgdir/"; }
PKGBUILD
    (cd "$stage" && PKGEXT=.pkg.tar.zst makepkg --nodeps --force >&2)
    output="matato-pi-$version-arch.pkg.tar.zst"
    mv "$stage/matato-pi-$version-1-$(uname -m).pkg.tar.zst" "$stage/$output"
  fi
  mv "$stage/$output" "artifacts/$output"
}

publish() {
  local version=$1 tag="v$1" file state expected actual commit
  local files=("artifacts/matato-pi-$version-ubuntu.deb" "artifacts/matato-pi-$version-arch.pkg.tar.zst" "artifacts/matato-pi-$version-macos.zip")
  for file in "${files[@]}"; do [[ -s $file && ! -L $file ]] || fail "Missing or empty package: $file"; done
  expected=$(printf '%s\n' "${files[@]##*/}" | LC_ALL=C sort)
  actual=$(find artifacts -maxdepth 1 -name "matato-pi-$version-*" -exec basename {} \; | LC_ALL=C sort)
  [[ $actual == "$expected" ]] || fail 'Expected exactly three platform packages for this version'
  if state=$(gh release view "$tag" --json isDraft --jq '.isDraft' 2>/dev/null); then
    [[ $state == true ]] || fail "$tag is already published"
  else
    commit=$(git rev-parse --verify HEAD)
    gh release create "$tag" --draft --target "$commit" --title "$tag" --generate-notes
  fi
  gh release upload "$tag" "${files[@]}" --clobber
  actual=$(gh release view "$tag" --json assets --jq '.assets[].name' | LC_ALL=C sort)
  [[ $actual == "$expected" ]] || fail 'Remote assets differ; release remains draft'
  gh release edit "$tag" --draft=false
}

case ${1:---help} in
  --help|-h) help ;;
  version) [[ $# == 1 ]] || fail 'version takes no arguments'; node scripts/semanticRelease.mjs ;;
  build) [[ $# == 3 ]] || fail 'build requires platform and version'; validate_version "$3"; build "$2" "$3" ;;
  publish) [[ $# == 2 ]] || fail 'publish requires version'; validate_version "$2"; publish "$2" ;;
  *) help >&2; exit 1 ;;
esac
