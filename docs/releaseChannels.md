# Release channels

`main` is the only long-lived branch. Both channels use the same build and packaging jobs for Linux and macOS, on x64 and arm64.

## Nightly

The Build and release workflow runs daily at 03:23 UTC. It builds `main` only after that exact commit passes the TypeScript workflow. A failing or unfinished CI run prevents publication. A commit already published as a nightly is skipped.

A nightly version looks like `0.2.0-nightly.20261105.123456.1`: the source package version, UTC date, workflow run ID, and run attempt. GitHub marks it as a prerelease, never Latest. To start it manually:

```sh
gh workflow run release.yml --ref main -f channel=nightly
```

## Stable

Stable publication is manual. Select a tested commit on `main` and an unused version greater than all existing stable tags:

```sh
gh workflow run release.yml --ref main \
  -f channel=stable -f version=0.2.0 -f ref=COMMIT_SHA
```

Omit `ref` to select the current `main`. The selected commit must have passed the TypeScript workflow for a push to `main`. Tags are immutable: an existing version is rejected. No merge automatically publishes a stable release.

The workflow compiles the selected source once, packages all four platform targets, then creates a draft release. It uploads packages and `SHA256SUMS` before publishing. A failed upload leaves a draft, not a public release. Inspect and remove an incomplete draft before retrying its version; never delete or replace a published version. Stable releases become GitHub's Latest release.

## Installation isolation

Stable uses Pi Bot (`pi-bot`); nightly uses Pi Bot Nightly (`pi-bot-nightly`). Their macOS bundle IDs and Electron profiles differ. Both keep their own executable inside their installation directory.

Production stable data remains in `~/.config/pi-bot`, with sessions in `~/.pi/agent/sessions`. Production nightly data is in `~/.config/pi-bot-nightly`, with sessions inside that directory. Explicit data/session path overrides still apply; do not point both channels at the same directories. Development paths are unchanged.

Stable defaults to port 4000; nightly defaults to port 4001. `PORT` overrides either default. A nightly does not copy stable settings or credentials. There is no automatic updater or channel-switching UI; install the asset for the required channel.
