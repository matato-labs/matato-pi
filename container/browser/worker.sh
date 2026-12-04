#!/bin/sh
set -eu
# Chromium only has loopback. Web requests can reach the public-web proxy, not the control socket.
socat TCP4-LISTEN:1080,bind=127.0.0.1,reuseaddr,fork,max-children=64 UNIX-CONNECT:/run/matato-browser/web.sock &
exec node --disable-sigusr1 /opt/matato/dist/browser/companion/worker.js
