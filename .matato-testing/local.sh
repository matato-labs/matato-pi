#!/usr/bin/env bash
# MatatoTesting invokes start and stop in the same disposable guest directory.
set -euo pipefail

state="$PWD/.fixture"
export TMPDIR="$state/tmp"
export PORT=18765
fixture=tests/support/matatoTestingFixture.ts

start() {
  local key archive
  read -r key _ < <(sha256sum package-lock.json)
  archive="$HOME/.cache/matato-pi-replay/$key.tar.gz"
  if [[ ! -f $archive ]]; then
    echo 'Dependencies missing. Run .matato-testing/prepareLocal.sh CONTAINER_ID on the host.' >&2
    return 1
  fi

  mkdir -m 700 "$state" "$TMPDIR"
  tar -xzf "$archive"
  node_modules/.bin/vite build > "$state/build.log" || return 1

  (
    node --import tsx "$fixture" &
    pid=$!
    echo "$pid" > "$state/pid"
    result=0
    wait "$pid" || result=$?
    echo "$result" > "$state/exit"
  ) </dev/null > "$state/fixture.log" 2>&1 &

  for ((i=0; i<200; i++)); do
    if grep -Fxq "MatatoTesting fixture ready: http://127.0.0.1:$PORT" "$state/fixture.log"; then
      return 0
    fi
    [[ ! -s $state/exit ]] || break
    sleep 0.1
  done
  tail -n 20 "$state/fixture.log" >&2
  return 1
}

stop() {
  # Nothing started if staging or the UI build failed.
  [[ -f $state/pid ]] || return 0
  local pid
  read -r pid < "$state/pid"
  if [[ ! -s $state/exit && $(readlink "/proc/$pid/cwd") == "$PWD" ]]; then
    kill -TERM "$pid" || [[ ! -d /proc/$pid ]]
  fi
  for ((i=0; i<200; i++)); do
    if [[ -s $state/exit ]]; then
      # The fixture closes the CLI, workers, and provider before it returns.
      if [[ $(< "$state/exit") == 0 ]] && ! compgen -G "$TMPDIR/matato-pi-e2e-*" >/dev/null; then
        return 0
      fi
      break
    fi
    sleep 0.1
  done
  echo 'Could not confirm clean fixture shutdown.' >&2
  tail -n 20 "$state/fixture.log" >&2
  return 1
}

case ${1:-} in
  start) start ;;
  stop) stop ;;
  *) echo 'Usage: local.sh start|stop' >&2; exit 2 ;;
esac
