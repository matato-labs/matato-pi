#!/bin/sh
set -eu

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

[ "$#" -eq 1 ] || fail 'Usage: sh installBackend.sh /path/to/pi-bot-VERSION-linux-ARCH.tar.gz'
[ "$(id -u)" -ne 0 ] || fail 'Run this installer as your normal user, not root.'
[ -f "$1" ] || fail 'Archive must be a local file. Only install archives from a trusted source.'

releases="$HOME/.local/share/pi-bot/releases"
launcher="$HOME/.local/bin/pi-bot"
mkdir -p -- "$releases" "$HOME/.local/bin"
if [ -e "$launcher" ] || [ -L "$launcher" ]; then
  [ -L "$launcher" ] || fail "Refusing to replace $launcher: not a symlink."
  case "$(readlink -- "$launcher")" in
    "$releases"/*/pi-bot/pi-bot) ;;
    *) fail "Refusing to replace unrelated symlink: $launcher" ;;
  esac
fi

stage=$(mktemp -d "$releases/bundle-XXXXXXXX")
trap '[ -z "$stage" ] || rm -rf -- "$stage"' EXIT
trap 'exit 1' HUP INT TERM

# Reject links and special files before extraction; each install uses a fresh directory.
tar -tzf "$1" --quoting-style=escape > "$stage/names"
tar -tvzf "$1" --quoting-style=escape > "$stage/types"
awk 'substr($0, 1, 1) != "-" && substr($0, 1, 1) != "d" { exit 1 }' "$stage/types" \
  || fail 'Archive contains a link or special file.'
while IFS= read -r name; do
  case "$name" in
    pi-bot/|pi-bot/*) ;;
    *) fail 'Archive entries must be inside pi-bot/.' ;;
  esac
  case "/$name/" in
    */../*|*/./*|*\\*) fail 'Archive contains an unsafe filename.' ;;
  esac
done < "$stage/names"

tar -xzf "$1" -C "$stage" --no-same-owner --no-same-permissions --keep-old-files
[ -x "$stage/pi-bot/runtime/node" ] && [ -x "$stage/pi-bot/pi-bot" ] \
  && [ -f "$stage/pi-bot/dist/cli/main.js" ] || fail 'Archive is missing its runtime or CLI.'
rm -- "$stage/names" "$stage/types"
ln -s -- "$stage/pi-bot/pi-bot" "$stage/launcher"
mv -Tf -- "$stage/launcher" "$launcher"
stage=''
printf 'Installed %s\nRun: %s install\nOld bundles and application data were not removed.\n' "$launcher" "$launcher"
