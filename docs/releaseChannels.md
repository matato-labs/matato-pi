# Prereleases and manual releases

`main` is the only long-lived branch. Both publication paths use the same Linux/macOS x64/arm64 build jobs.

## Automatic prereleases

Each push to `main` creates a GitHub prerelease after its TypeScript CI run succeeds. Main-branch CI runs do not cancel one another. Failed commits do not publish. Rerunning CI for an already published commit skips publication.

The tag is `build-<full commit SHA>`. Package versions remain those in the selected source commit. There is no nightly schedule or nightly version. Prereleases never become GitHub's Latest release and do not change the stable release or commit version changes to `main`.

Prerelease packages can have the same internal version and filenames across commits. The GitHub tag and release URL identify the source commit. These builds use the same application identity and data as stable; they are not separate installations. Installing a prerelease can replace stable or migrate its database.

## Manual stable releases

When ready, run Build and release manually from `main`, with a new stable version:

```sh
gh workflow run release.yml --ref main -f version=0.2.0
```

To release a previously tested commit instead of the current `main`:

```sh
gh workflow run release.yml --ref main -f version=0.2.0 -f ref=COMMIT_SHA
```

The commit must be on `main` and must have passed the TypeScript workflow for a push to `main`. The version must be unused and greater than existing stable tags. It sets the packaged version only; it does not edit the source version on `main`.

All platform builds must pass before publication starts. The publisher creates a draft, uploads packages and `SHA256SUMS`, then publishes it. Stable releases use `v<version>` and become Latest. An upload failure leaves a draft; inspect and remove that incomplete draft before retrying. Published tags are never moved or reused.

There is no automatic updater, channel-switching UI, separate application identity, or production-code change in this workflow.
