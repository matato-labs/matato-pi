# Build and install Matato Pi Desktop

The Linux x64 release has two parts. Download the `matato-pi-desktop_<version>_amd64.deb` installer from [GitHub Releases](https://github.com/matato-labs/matato-pi/releases). Its matching server image is `ghcr.io/matato-labs/matato-pi:v<version>`. Desktop does not include or launch a native server. It can connect to a remote server without Docker on the desktop machine.

On Debian or Ubuntu, install the downloaded file with `sudo apt install ./matato-pi-desktop_<version>_amd64.deb` (replace `<version>` with the release version). Open **Matato Pi Desktop** from the application menu. To uninstall the client, run `sudo apt remove matato-pi-desktop`. This does not stop or remove the server. See [deployment and recovery](dockerDeployment.md) for server setup.

## Install on Arch Linux or Omarchy

Download the same `.deb`. Get the [user installer](../scripts/installDesktop.sh) from the matching Git tag. For example, from your downloads directory:

```sh
version=1.2.3  # Replace with the downloaded release version (no leading v).
curl -fLO "https://raw.githubusercontent.com/matato-labs/matato-pi/v$version/scripts/installDesktop.sh"
bash installDesktop.sh "matato-pi-desktop_${version}_amd64.deb"
```

Use your desktop account, not sudo. This path requires `libarchive`, `desktop-file-utils`, the system libraries used by Electron (including GTK 3, ALSA and NSS), and working unprivileged user namespaces for the Chromium sandbox. The installer does not change host sandbox settings. Open **Matato Pi Desktop** from the application menu.

To upgrade, close Desktop and install the new version the same way. The new menu entry replaces the old one. To uninstall, delete the version folders under `$XDG_DATA_HOME/matato-pi-desktop/`, the `applications/matato-pi-desktop.desktop` entry, and `icons/hicolor/128x128/apps/matato-pi-desktop.png` under the same XDG data home (default `~/.local/share`). Keep the separate Matato and Pi profile folders.

## Build locally without publishing

Use Linux, Node.js 24 or newer, npm, and `dpkg-deb`. Run from the repository root:

```sh
npm ci
npm run package
```

The installer is in `artifacts/`. The unpacked Electron client is in `out/`. The installer includes Electron, the offline connection screen, and a Compose file. It does not need system Node.js or Pi. The build targets the host CPU (x64 or arm64). Published builds target x64.

With Docker available, `bash scripts/release.sh build 1.2.3` builds both the local server image and installer with version `1.2.3`. It does not push an image or create a release. To build just the server, use the Dockerfile.

## Release automation

Pull requests build the installer and start the image with Compose on an isolated runner. They cannot publish. A successful push build on `main` triggers the release workflow for that exact commit. The workflow uses the existing Conventional Commits version selection. It uploads the installer to a draft, pushes the server image with the matching version tag, and publishes the GitHub Release only after both operations succeed. A retry can resume a draft. It does not replace a published release.

Maintainers must allow the release workflow to write GitHub Packages and repository contents. Set the GHCR package visibility to public if users must pull without registry credentials.
