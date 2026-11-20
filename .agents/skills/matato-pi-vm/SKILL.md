---
name: matato-pi-vm
description: Start the local Omarchy test VM, connect with Tailscale SSH, and build or test Matato Pi from a GitHub pull request number.
---

# Test Matato Pi in the Omarchy VM

The libvirt VM is `omarchy-base` under `qemu:///session`. Its Tailscale hostname and guest user are both `leon-test`. Use the host for VM controls and SSH; do all setup and testing inside the guest.

## Start and connect from the host

```sh
virsh -c qemu:///session domstate omarchy-base
```

If the state is `shut off`, run:

```sh
virsh -c qemu:///session start omarchy-base
```

Wait for `leon-test` to show online in `tailscale status`, then connect:

```sh
tailscale ssh leon-test@leon-test
```

If the name does not resolve, use the current Tailscale IP shown in `tailscale status`. First check `whoami` and `hostname` in the guest. If Tailscale requires identity verification, present the approval link from that attempt to the user and retry after approval. Do not enable password SSH, open a port, or change tailnet policy to bypass approval.

## Set up the requested pull request inside the guest

Use `/skill:matato-pi-vm 123` for PR #123 in `matato-labs/matato-pi`. Ask for the PR number if it was not supplied. Run only trusted PRs: `npm ci` and the build execute PR code. If the PR ref is missing, stop; do not fall back to the default branch. Use a fresh checkout to avoid overwriting guest work. Install Git and Node.js 24 or newer (with npm) in the guest if needed. If Pi is missing, install it as the guest user with `npm install -g --ignore-scripts @earendil-works/pi-coding-agent` using a user-owned Node installation. Check `node --version` and `pi --version`. Configure Pi provider credentials in the guest only if the test needs them; do not copy host credentials.

```sh
pr=123 # Replace with the requested PR number.
checkout=$(mktemp -d "$HOME/matato-pi-test.XXXXXX") &&
  cd "$checkout" &&
  git init -q &&
  git remote add origin https://github.com/matato-labs/matato-pi.git &&
  git fetch --no-tags origin "refs/pull/$pr/head" &&
  git switch --detach FETCH_HEAD &&
  git rev-parse HEAD &&
  npm ci &&
  npm run build
```

Report the PR number and the commit tested. This checks out the PR head, not GitHub's simulated merge commit. Follow that checkout's `AGENTS.md` for test commands. For the web app, run `npm run backend` inside the guest; for Electron, open a terminal in the guest desktop and run `npm run desktop` from the checkout. Use a disposable VM or a dedicated guest user with a fresh home before launching a PR build that must not touch existing app data. A fresh checkout does not isolate the database. If neither is available, stop after the build. Do not run desktop and web against the same data directory at the same time. The backend has no user login: keep it on guest localhost and do not publish it with Tailscale Serve.

To stop the VM when asked, exit SSH and run `virsh -c qemu:///session shutdown omarchy-base` from the host. Check `domstate` again to confirm it is off.
