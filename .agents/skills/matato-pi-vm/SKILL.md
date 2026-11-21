---
name: matato-pi-vm
description: Connect to the existing Omarchy VM over Tailscale SSH and, when requested, run the desktop app from a pull request.
disable-model-invocation: true
---

# Connect to the Omarchy VM

Use `/skill:matato-pi-vm` to connect. Pass a PR number when the user asks to run the desktop app from that PR.

```sh
tailscale ssh leon-test@leon-test
```

Confirm that `whoami` and `hostname` both return `leon-test`. If the connection fails, report the error.

## Run the desktop app from a pull request

Do this only when the user explicitly asks to run a PR. In the guest, use the existing `matato-labs/matato-pi` checkout. If `git status --short` shows changes, stop without stashing or discarding them.

```sh
pr=123 # Replace with the requested PR number.
git fetch --no-tags https://github.com/matato-labs/matato-pi.git "refs/pull/$pr/head" &&
  git switch --detach FETCH_HEAD &&
  git rev-parse HEAD
```

This checks out the PR branch tip, not the simulated merge commit. If checkout fails, stop. In a terminal in the `leon-test` guest desktop session, run from the same checkout:

```sh
npm ci && npm run desktop
```

These commands execute PR code as `leon-test`, with access to that account's files. Ask before installing missing tools. Report the PR number, commit SHA, and whether the desktop app opened.
