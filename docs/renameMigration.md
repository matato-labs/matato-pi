# Rename deployment and existing data

The app is now Matato Pi. Its CLI is `matato-pi`, its native desktop executable is `matatoPi`, and app-specific environment variables use `MATATO_PI_`. The separate skills repository is `matato-skills`. The code-analysis tool and its configuration are `matis` and `matis.json`.

## Build and install

Use Node.js 24 or newer:

```sh
npm ci
npm run make
sudo apt install ./out/make/deb/x64/matato-pi_*.deb
matato-pi --help
```

Debian packaging requires `dpkg` and `fakeroot`. To create only a ZIP:

```sh
npm run build
npx --no-install electron-forge make --targets @electron-forge/maker-zip
```

Keep the extracted ZIP folder intact. On Linux, run `./resources/launcher.sh --help` or `./matatoPi --help` from that folder. This repository does not provide an `npm install -g` CLI.

## Existing installations

There is no automatic data migration. Stop the previous backend, desktop app, service, and all workers before changing the installation. Back up the entire previous data directory, SQLite database and any WAL/SHM files, media, development sessions, and encryption key while all processes are stopped. Keep the backup and previous executable for recovery. Never run both installations against the same data or production sessions.

The new production data directory is `~/.config/matato-pi`; development uses `~/.config/matato-pi-dev`. The database filename is `matato-pi.sqlite3` in either directory. Production sessions remain in `~/.pi/agent/sessions`; development sessions remain in the selected data directory's `sessions` folder. Media remains in its `channelMedia` folder. Copying only the database does not copy media or development sessions.

The previous app's data directory and database filename are not discovered or changed. Without an operator-managed copy to the new directory and database filename, the app creates a separate workspace. A path change does not upgrade an incompatible database schema.

The secret-encryption authenticated context also changes. Previously encrypted settings and channel tokens cannot be decrypted by the renamed app, even with the same encryption key. Before moving a database, make sure you can re-enter every required secret from its secure source. Set `MATATO_PI_SECRETS_KEY` and re-enter encrypted settings and channel tokens before enabling channels or workers. Do not enable live automations during migration verification. If you cannot recover the secrets, keep the previous installation stopped and preserve its backup; do not overwrite encrypted records.

Update operator-managed service names, executable paths, desktop shortcuts, monitoring service filters, environment files, and external integrations. Remove all previous app-prefixed environment variables from the service and shell environment before starting the new app, especially secret keys and bridge credentials. The renamed worker environment filter uses the new prefix; it must not inherit obsolete credentials. Custom bridge clients must use `MATATO_PI_` variables and the `X-Matato-Pi-Session` header. No system services or external runtime data are changed by this repository update.
