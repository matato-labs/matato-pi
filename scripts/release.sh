#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "$*" >&2; exit 1; }

help() {
  cat <<'HELP'
Usage: bash scripts/release.sh

Detect native Ubuntu/Arch, check gh authentication, fetch origin tags, select
and validate the version, build one native package, then publish it.
Optional debugging commands:
       bash scripts/release.sh version
       bash scripts/release.sh build <ubuntu|arch> <version>
       bash scripts/release.sh publish <version> [ubuntu|arch]

Local builds only, on the matching distro and native architecture.
Requires Node 24+, npm, Git, authenticated gh and native Electron build tools.
Ubuntu requires dpkg-deb; Arch requires makepkg (run as a normal user).
version uses Conventional Commits and stable tags on main. It fails when no
release is needed. Missing version dependencies are installed automatically.
build installs locked dependencies and stamps a temporary tracked-source copy.
Output: artifacts/matato-pi-<version>-ubuntu.deb OR -arch.pkg.tar.zst.
Packages install the desktop runtime, CLI, sandbox helper and desktop launcher.
publish requires a pushed source commit. It creates or resumes a draft
v<version>, uploads one package, checks the exact remote asset set, then
publishes. It refuses changes to published releases. No Actions storage.
HELP
}

validate_version() {
  [[ $1 =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || fail 'Expected stable major.minor.patch version'
}

detect_platform() {
  [[ $(uname -s) == Linux ]] || fail 'Only native Ubuntu/Arch Linux is supported'
  [[ -r /etc/os-release ]] || fail 'Missing /etc/os-release'
  local ID='' ID_LIKE='' platform
  . /etc/os-release
  case "$ID" in ubuntu|arch) echo "$ID"; return ;; esac
  for platform in ubuntu arch; do
    if [[ " $ID_LIKE " == *" $platform "* ]]; then echo "$platform"; return; fi
  done
  fail "Unsupported Linux distribution: $ID"
}

build() {
  local platform=$1 version=$2 stage package output arch
  [[ $platform == "$(detect_platform)" ]] || fail "Build $platform on its matching native distro"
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
  local version=$1 platform=$2 tag="v$1" file state expected actual commit
  [[ $platform == "$(detect_platform)" ]] || fail "Publish $platform on its matching native distro"
  case "$platform" in
    ubuntu) file="artifacts/matato-pi-$version-ubuntu.deb" ;;
    arch) file="artifacts/matato-pi-$version-arch.pkg.tar.zst" ;;
  esac
  [[ -s $file && ! -L $file ]] || fail "Missing or empty package: $file"
  expected=${file##*/}
  if state=$(gh release view "$tag" --json isDraft --jq '.isDraft' 2>/dev/null); then
    [[ $state == true ]] || fail "$tag is already published"
  else
    commit=$(git rev-parse --verify HEAD)
    gh release create "$tag" --draft --target "$commit" --title "$tag" --generate-notes
  fi
  gh release upload "$tag" "$file" --clobber
  actual=$(gh release view "$tag" --json assets --jq '.assets[].name' | LC_ALL=C sort)
  [[ $actual == "$expected" ]] || fail 'Remote assets differ; release remains draft'
  gh release edit "$tag" --draft=false
}

version() {
  if [[ ! -d node_modules/semantic-release ]]; then npm ci >&2 || return $?; fi
  node scripts/semanticRelease.mjs
}

main() {
  local platform releaseVersion
  platform=$(detect_platform)
  gh auth status
  git fetch origin --tags
  releaseVersion=$(version)
  validate_version "$releaseVersion"
  build "$platform" "$releaseVersion"
  publish "$releaseVersion" "$platform"
}

if [[ $# == 0 ]]; then
  main
  exit
fi

case $1 in
  --help|-h) help ;;
  version) [[ $# == 1 ]] || fail 'version takes no arguments'; version ;;
  build) [[ $# == 3 ]] || fail 'build requires platform and version'; validate_version "$3"; build "$2" "$3" ;;
  publish)
    [[ $# == 2 || $# == 3 ]] || fail 'publish requires version and optional platform'
    validate_version "$2"
    publish "$2" "${3:-$(detect_platform)}"
    ;;
  *) help >&2; exit 1 ;;
esac
