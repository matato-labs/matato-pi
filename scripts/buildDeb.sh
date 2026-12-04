#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

version=${MATATO_DESKTOP_VERSION:-$(node -p 'require("./package.json").version')}
[[ $version =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || { echo 'Expected a stable version' >&2; exit 1; }
case $(uname -sm) in
  'Linux x86_64') arch=amd64; bundle_arch=x64 ;;
  'Linux aarch64') arch=arm64; bundle_arch=arm64 ;;
  *) echo 'Debian packaging requires native Linux x64 or arm64' >&2; exit 1 ;;
esac

name=matato-pi-desktop
bundle="out/Matato Pi Desktop-linux-$bundle_arch"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

install -d "$stage/opt" "$stage/DEBIAN" artifacts
cp -a "$bundle" "$stage/opt/$name"
chmod 755 "$stage" "$stage/opt/$name"
# dpkg-deb records root ownership. Electron can use its sandbox on Ubuntu hosts
# that restrict unprivileged user namespaces.
chmod 4755 "$stage/opt/$name/chrome-sandbox"
install -Dm644 scripts/matatoPi.desktop "$stage/usr/share/applications/$name.desktop"
install -Dm644 scripts/matatoPi.png "$stage/usr/share/icons/hicolor/128x128/apps/$name.png"

cat > "$stage/DEBIAN/control" <<CONTROL
Package: $name
Version: $version
Architecture: $arch
Maintainer: Matato Labs <matato-labs@users.noreply.github.com>
Section: utils
Priority: optional
Depends: libasound2t64 | libasound2, libatk-bridge2.0-0, libatk1.0-0, libatspi2.0-0, libc6, libcairo2, libcups2, libdbus-1-3, libdrm2, libexpat1, libgbm1, libgcc-s1, libglib2.0-0, libgtk-3-0, libnspr4, libnss3, libpango-1.0-0, libstdc++6, libudev1, libx11-6, libxcb1, libxcomposite1, libxdamage1, libxext6, libxfixes3, libxkbcommon0, libxrandr2
Description: Desktop client for Matato Pi
 Connect to a local Docker or remote Matato Pi server.
CONTROL

dpkg-deb --root-owner-group -Zxz -z2 --build "$stage" "artifacts/${name}_${version}_${arch}.deb"
