# Desktop packages

The original TypeScript CI checks pull requests and pushes to `main`. After successful push CI on `main`, the separate release workflow downloads that run's tested Linux ZIP and reuses its compiled application files. It packages Linux x64/ARM64 ZIP and Debian packages, plus macOS Intel/Apple Silicon ZIP packages, with native dependencies rebuilt for each target. Each target runs the packaged desktop and headless backend tests before publication. GitHub Releases include the packages and `SHA256SUMS`. The release workflow must exist on the default branch before GitHub can trigger it.

## macOS

Download the `darwin-arm64` ZIP for Apple Silicon or the `darwin-x64` ZIP for Intel. Extract it and move `Pi Bot.app` to `/Applications`. Open the app to start the desktop and its local backend.

The macOS builds are unsigned and are not notarized. Gatekeeper can block downloaded builds. Verify the download source and checksum before using the macOS Privacy & Security settings to permit it. Some managed Macs do not permit unsigned applications.

To start only the backend, run:

```sh
"/Applications/Pi Bot.app/Contents/Resources/launcher.sh" backend
```

The launcher uses the app's Electron runtime. It does not require a separate Node installation. No `pi-bot` command, background service, or boot startup is installed on macOS. Stop the backend with Ctrl+C. Do not run the desktop and headless backend against the same data directory at the same time.

Pi CLI authentication and private HTTPS access remain separate prerequisites. This packaging change does not add automatic updates.
