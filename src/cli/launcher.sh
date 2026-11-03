#!/bin/sh
set -eu

launcher=$(readlink -f "$0")
app_dir=$(dirname "$(dirname "$launcher")")
export NODE_ENV=${NODE_ENV:-PROD}

if [ "$#" -eq 0 ]; then
  unset ELECTRON_RUN_AS_NODE
  exec "$app_dir/piBot"
fi

export ELECTRON_RUN_AS_NODE=1
exec "$app_dir/piBot" "$app_dir/resources/app.asar/dist/cli/main.js" "$@"
