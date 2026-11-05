# Soft UI packaged Electron verification

## Result

`npm run package` succeeded (exit 0). Forge packaged Linux x64 and completed the postPackage hook. The build reported only the existing >500 kB chunk warning.

`find out -maxdepth 3` confirmed the actual native executable:

```text
out/Matato Pi-linux-x64/matatoPi.bin
out/Matato Pi-linux-x64/matatoPi -> resources/launcher.sh
```

`DISPLAY=:1 xdpyinfo` succeeded (X.Org 24.1.14). No Xvfb was needed.

The packaged executable passed all existing Electron tests:

```sh
DISPLAY=:1 MATATO_PI_ELECTRON_PATH="$PWD/out/Matato Pi-linux-x64/matatoPi.bin" npm run test:electron
```

**17 passed, 0 failed, 0 skipped, 40.4 seconds; exit 0.** Playwright used one worker and zero retries. There were no sandbox, launch, CSS, or label failures. No retries or environment relaxation were used.

## Evidence and coverage

- `.impeccable/review/softElectronPackage.log`: complete package output.
- `.impeccable/review/softElectronTests.log`: complete output with all 17 test results.
- `.impeccable/review/make.log`: existing installer blocker evidence.

The passing suite covers packaged restart persistence, settings defaults, archived read-only history, admitted archived turns, streaming status replacement, extension input, durable follow-up recovery, transcript scroll boundaries, remote selection, remote HTTP failure recovery, stalled navigation recovery, certificate rejection, offline recovery, backend launcher, and concurrent data-owner rejection.

The layout test verifies 1280×860 panel ordering, unclipped composer, preserved draft, detail-panel expansion, and 390×844 drawers. It checks initial focus, Tab/Shift+Tab focus containment, Escape dismissal, and restored focus. The narrow CSS test also passed. Updated Bot labels worked in the real packaged renderer.

The tests assert observable state and persisted results, not only successful launch. Existing fixtures provide the mock Pi RPC executable. `desktopEnvironment` isolates HOME, USERPROFILE, XDG_CONFIG_HOME and XDG_CACHE_HOME in temporary test directories. The suite uses local fixture servers. No user application data, sessions, or browser profile was intentionally accessed or changed. No source or test files were modified by this verification.

## Remaining blocker and limits

Installer creation remains blocked by missing `dpkg`. The existing `npm run make` evidence reports: `Cannot make for deb, the following external binaries need to be installed: dpkg`. A successful Forge package and Electron test run do not clear that blocker. No tooling was installed, and `make` was not retried.

Only the existing packaged Electron suite was run. It does not directly test the exact 899/900-pixel breakpoint boundary or every theme visually. No PR was created.
