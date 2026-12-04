#!/usr/bin/env bash
# Install the official Linux Desktop .deb for one user on Arch/Omarchy.
set -euo pipefail

fail() { echo "$*" >&2; exit 1; }

[[ $# == 1 && -f $1 ]] || fail 'Usage: bash installDesktop.sh matato-pi-desktop_<version>_<arch>.deb'
[[ $EUID != 0 ]] || fail 'Run as the desktop user, not root'
name=matato-pi-desktop
file=${1##*/}
case $(uname -sm) in
  'Linux x86_64') arch=amd64 ;;
  'Linux aarch64') arch=arm64 ;;
  *) fail 'Unsupported host' ;;
esac
[[ $file =~ ^matato-pi-desktop_([0-9]+\.[0-9]+\.[0-9]+)_${arch}\.deb$ ]] || fail 'Expected an official installer for this CPU'
version=${BASH_REMATCH[1]}

data=${XDG_DATA_HOME:-$HOME/.local/share}
# The desktop entry quotes Exec. Reject characters with special meaning in that field.
[[ $data == /* && $data != *['"$`%\']* && $data != *[[:cntrl:]]* ]] || fail 'Unsupported desktop entry path'
dest="$data/$name/$version"
command -v desktop-file-install >/dev/null || fail 'Install desktop-file-utils'
command -v bsdtar >/dev/null || fail 'Install libarchive'

[[ ! -e $dest ]] || fail "Version is already installed: $dest"
mkdir -p "$data/$name"
stage=$(mktemp -d "$data/$name/.install.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
bsdtar -xOf "$1" data.tar.xz | bsdtar -x -C "$stage" -f -
app="$stage/opt/$name"
chmod 755 "$app/chrome-sandbox"
[[ -x $app/$name ]] || fail 'Missing desktop executable'
desktop-file-install --dir="$stage/menu" \
  --set-key=Exec --set-value="env -u ELECTRON_RUN_AS_NODE \"$dest/$name\"" \
  "$stage/usr/share/applications/$name.desktop"
install -Dm644 "$stage/usr/share/icons/hicolor/128x128/apps/$name.png" "$data/icons/hicolor/128x128/apps/$name.png"
mkdir -p "$data/applications"
mv -T "$app" "$dest"
mv -f "$stage/menu/$name.desktop" "$data/applications/$name.desktop"
echo "Installed $file. Open Matato Pi Desktop from the application menu."
