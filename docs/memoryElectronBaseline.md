# Electron baseline comparison

## Result

The packaged baseline ran all 17 existing Electron tests once: **11 passed, 6 failed**, exit status 1, approximately 1.1 minutes. Playwright used one worker and zero retries. The candidate log reports the same 11 passes and six failures, approximately 1.2 minutes. After normalizing checkout paths, the complete failure report is identical except for the final elapsed-time value.

**None of the six reported candidate failures is new relative to this baseline run.** This does not establish full memory acceptance or approve the PR. Four remote tests fail during fixture setup, before their named behaviors are exercised.

## Baseline proof

Isolated checkout: `/home/leon/.t3/worktrees/matato-pi/t3-2024bf23`.

```text
git rev-parse HEAD origin/main
e51c1c4ee273f7dcdedfcef4c6ba34cd4071e0a2
236fc6a470d0a2dac71f544d63c8cb91a053d4e4

git diff --exit-code origin/main -- src tests scripts forge.config.cjs 'package*.json' pi-package
# exit 0, no output, both before installation and after testing
```

HEAD includes research fixtures but its scoped application, tests, scripts, package files, Forge configuration, and Pi package match `origin/main` exactly. The candidate's uncommitted application changes are absent.

Lockfile SHA-256 values match the corresponding `git show origin/main:<path> | sha256sum` output:

```text
package-lock.json
89b0f129953660b8f4d76b861ca0fb06602a64aa45f092bda2d9fc2213e9d8ce
pi-package/package-lock.json
3e19d139a0b773787d72d03d0ddaed318b13cfddd70bfe515020d9d9a149aa24
```

Node: v26.13.0. npm: 11.20.0. Locked Electron: 45.1.0. Both dependency directories are local to this checkout, not symlinks to the candidate.

## Commands and build

```sh
npm ci --ignore-scripts
npm run rebuild:node
(cd pi-package && npm ci --ignore-scripts)
npm run make -- --targets=@electron-forge/maker-zip
MATATO_PI_ELECTRON_PATH="$PWD/out/Matato Pi-linux-x64/matatoPi.bin" npm run test:electron
npm run rebuild:node
```

Installation and ZIP packaging succeeded. Artifact:

```text
/home/leon/.t3/worktrees/matato-pi/t3-2024bf23/out/make/zip/linux/x64/Matato Pi-linux-x64-0.2.0.zip
```

Vite emitted the existing bundle-size warning. No Debian package or system-package installation was attempted. The actual packaged native executable ran the tests, not a mocked Electron launcher. Existing fixtures use isolated application directories and synthetic Pi transport. No model or API-key use was added.

## Matching failures

| Test definition | Baseline and candidate assertion | Observed result |
| --- | --- | --- |
| `tests/electron/parity.spec.ts:289` — packaged narrow CSS viewport | `parityFixture.ts:182`, called from `parity.spec.ts:308` | `#composer-action`: expected `clipped: false`, got `true`; `reachable` and `withinViewport` both remain `true`. |
| `tests/electron/remote.spec.ts:17` — main-page selector | `desktopRemoteFixture.ts:25`, called from `remote.spec.ts:25` | Neither the exact `Desktop connections` link nor the `Workspace` combobox exists for the fixture's visibility assertion. |
| `tests/electron/remoteFailures.spec.ts:36` — proxy HTTP errors | `desktopRemoteFixture.ts:25`, called from `remoteFailures.spec.ts:40` | Same missing fixture selector; HTTP recovery is not reached. |
| `tests/electron/remoteFailures.spec.ts:57` — stalled remote navigation | `desktopRemoteFixture.ts:25`, called from `remoteFailures.spec.ts:61` | Same missing fixture selector; stalled-navigation behavior is not reached. |
| `tests/electron/remoteFailures.spec.ts:90` — untrusted HTTPS certificate | `desktopRemoteFixture.ts:25`, called from `remoteFailures.spec.ts:102` | Same missing fixture selector; certificate rejection is not reached. |
| `tests/electron/workspaceLayout.spec.ts:3` — narrow drawer keyboard access | `workspaceLayout.spec.ts:70` | Exact `Manage bots` link is not found for the focus assertion. |

All assertions time out after 5000 ms. The baseline composer already has `after:-inset-1` at `src/ui/components/composer.tsx:267`; the clipping assertion compares `scrollWidth > clientWidth + 1`. This explains a possible measurement issue but is not a separately proven root cause. No source, fixture, or assertion was changed to make these tests pass.

## Evidence

Raw logs:

```text
/tmp/memory-electron-baseline/install.log
/tmp/memory-electron-baseline/make.log
/tmp/memory-electron-baseline/electron.log
/tmp/memory-electron-baseline/restoreNode.log
```

Candidate comparison input, read only:

```text
/tmp/memory-verification-round2/electron.log
```

Baseline failure contexts and retained traces are under this checkout's `test-results/`:

```text
parity-packaged-narrow-CSS-7f593--and-keyboard-focus-visible/
remote-one-main-page-selec-05639-nnections-and-workers-Local/
remoteFailures-proxy-HTTP--6225e-out-a-false-saved-selection/
remoteFailures-the-native--4d3d0-emote-navigation-is-stalled/
remoteFailures-untrusted-H-4ceea-by-the-real-desktop-browser/
workspaceLayout-desktop-pl-9c141-drawers-keyboard-accessible/
```

Each directory contains `error-context.md` and `trace.zip`. Open a trace with `npx playwright show-trace <absolute-trace-path>`. No separate screenshots were captured. Failures were retained without retries.

## Cleanup and limits

The checkout's Node SQLite ABI was restored with `npm run rebuild:node`. A fresh in-memory SQLite query succeeded under Node ABI 147, SQLite 3.53.4. A process-list check found no remaining process whose command contained this checkout's packaged `out/` path. No parent service was killed and no parent dependency directory was modified. The scoped baseline diff remains empty.

Only this report was added. No commit or PR was created. Unit checks, default Debian packaging, live model trials, and deeper diagnosis of the six existing failures were outside this baseline task. Existing failures still leave acceptance gaps; matching baseline failures do not prove that all memory behavior is correct.
