#!/bin/sh
set -eu

launcher=$0
while [ -L "$launcher" ]; do
  directory=$(cd -P "$(dirname "$launcher")" && pwd)
  launcher=$(readlink "$launcher")
  case "$launcher" in /*) ;; *) launcher=$directory/$launcher ;; esac
done
app_dir=$(cd -P "$(dirname "$launcher")/.." && pwd)
runtime=$app_dir/piBot.bin
resources=$app_dir/resources
if [ -d "$app_dir/MacOS" ]; then
  runtime=$app_dir/MacOS/piBot
  resources=$app_dir/Resources
fi
export NODE_ENV=${NODE_ENV:-PROD}

if [ "$#" -eq 0 ] || { [ "$#" -eq 1 ] && [ "$1" = --tailscale ]; }; then
  if [ "$(uname -s)" = Linux ] && [ -z "${DISPLAY:-}" ] && [ -z "${WAYLAND_DISPLAY:-}" ]; then
    echo 'Pi Bot desktop needs a display. Run piBot backend for headless use.' >&2
    exit 1
  fi
  unset ELECTRON_RUN_AS_NODE
  exec "$runtime" "$@"
fi

export ELECTRON_RUN_AS_NODE=1
exec "$runtime" "$resources/app.asar/dist/cli/main.js" "$@"
