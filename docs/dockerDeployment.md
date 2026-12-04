# Matato Pi deployment and recovery

Matato Pi Desktop is a client. Matato Pi is the server and owns the database, workspace, Pi processes, schedules, and channels. Closing Desktop must not stop the server. A remote workstation needs Desktop and access to the server, not Docker or a local Pi installation.

See [package installation and image distribution](packaging.md) and the [recorded replacement and restore check](screenshots/dockerDeployment/verification.md).

## Choose where the server runs

For managed local startup, install native Linux Docker Engine with Compose and the matching Matato Pi Desktop package. The desktop user needs access to a local Docker socket. Managed startup does not support rootless Docker, UID remapping, or Docker Desktop's VM. These restrictions do not apply to a client connecting to an existing server. Open **Matato Pi Desktop** from the application menu. It checks for Matato Pi at `http://127.0.0.1:4000`. If no server is ready, use the packaged connection screen to start Docker or connect to a remote HTTPS origin. Do not start a second server when an incompatible service owns that port.

For remote access, publish the server port only on the Docker host's loopback interface. Put a private, access-controlled HTTPS proxy in front of it. Configure `MATATO_PI_EXTERNAL_ORIGIN` as that exact HTTPS origin. The proxy must forward both ordinary HTTP and WebSocket upgrades and preserve the external Host. An allowed origin is **not** a login. Do not publish this API directly to a LAN or the internet.

## Choose the two host folders

| Folder | Contents |
| --- | --- |
| Matato data | SQLite database and migrations, workspace files, bot memory, custom Pi package, and application logs |
| Pi profile | The `.pi` folder, including its `agent` subfolder with provider configuration, extensions, and session transcripts |

Use a dedicated Pi profile for a new server. Selecting an existing `.pi` profile gives the container read and write access to that profile, not just its transcripts. Provider access must work inside the container: a host-only command, executable path, keyring, or loopback service does not become available through a file mount. Matato integration secrets from the OS keyring do not migrate in this release.

For a new Pi profile, configure its provider in the running container. For example, from the matching Compose project run `docker compose exec server pi auth login <provider> --api-key` and enter the key at Pi’s prompt. Do not put keys in Compose files or command arguments. This configures Pi, not Matato Secrets.

Use private, local filesystem directories owned by the account running the server. SQLite locking and file ownership must work on this filesystem. Use the same non-root UID and GID when replacing the container. Do not fix permission failures by running the service as root or recursively changing permissions on a shared Pi installation.

## Start a headless server

Desktop is not required on the Docker host. Use the deployment files from the matching source tag, or extract them from the released image. The latter requires no checkout, Node installation, or running container. Replace `vX.Y.Z` with the actual release tag. Extract into a **new empty directory** so you do not overwrite local changes:

```sh
export MATATO_SERVER_IMAGE=ghcr.io/matato-labs/matato-pi:vX.Y.Z
mkdir matato-deployment && cd matato-deployment || exit 1
image_container=$(docker create "$MATATO_SERVER_IMAGE") || exit 1
docker cp "$image_container:/opt/matato/deployment/." .
docker rm "$image_container"
```

For a **new** profile on native Linux, configure the two writable folders and run Compose there:

```sh
export MATATO_SERVER_IMAGE=ghcr.io/matato-labs/matato-pi:vX.Y.Z
export MATATO_UID="$(id -u)" MATATO_GID="$(id -g)"
export MATATO_DATA_DIR="$HOME/.local/share/matato-pi/data"
export MATATO_PI_DIR="$HOME/.local/share/matato-pi/pi"
mkdir -p -m 700 "$MATATO_DATA_DIR" "$MATATO_PI_DIR"
# First use only. An existing lock must never be overwritten.
(umask 077; set -C; printf 'matato-pi:docker-profile-v1\n' > "$MATATO_DATA_DIR.lock") &&
  docker compose up -d --wait
```

The regular file beside the data folder prevents the old native binary from starting. The container also takes an exclusive lock inside the data folder. On later starts, keep the same environment and run only `docker compose up -d --wait`. Do not recreate the marker. Check readiness with `curl --fail http://127.0.0.1:4000/api/ready`. If startup fails, inspect `docker compose logs server` and stop the failing project with `docker compose stop` before changing permissions or paths. Use `docker compose down` to remove the containers without removing the bind mounts.

## Replace an existing native install

1. Record the current Matato data and Pi profile paths and the installed Matato version. For a standard production install these paths are `~/.config/matato-pi` and `~/.pi`. Check the actual paths if you have more than one profile.
2. Stop the old app and server. Stop other processes writing the selected profile before taking a backup. If shutdown reports an active worker or the old instance still owns its lock, resolve that first. Do not force migration by deleting a lock.
3. Back up **both** folders with their ownership and permissions to another storage location. Keep this copy unchanged. Verify that you can read the archive and restore it into an empty location before using the live data.
4. Choose those original folders in Desktop when starting the local container. The server must see the **same canonical absolute paths**: SQLite rows refer to transcript files by absolute path. Choosing an empty folder starts a different workspace; it does not import history.
5. Open a known conversation. Check an older message, submit a new turn, and check its reply. Close Desktop, connect again, and verify that the same server and session are still available. Keep the pre-upgrade backup until you have tested a restore.

## Shared Chromium tabs

Compose starts two isolated browser workers and a network gateway from the same server image. Desktop receives frames and sends input over the server connection; it does not use a local browser profile or display server for these tabs. Two sessions can use browsers at the same time. Other Pi work does not require an available browser worker.

Use a Linux Docker host with working unprivileged user namespaces. Keep the supplied seccomp profile at `container/browser/chromiumSeccomp.json` relative to the Compose file. Do not disable Chromium's sandbox or run the containers in privileged mode. The shared browser permits public IPv4 web destinations on ports 80 and 443 by default. Port 47631 is reserved for internal worker registration and must not be published or used for the API.

To let a bot reach an HTTP/MCP service on the Docker host, or let a browser display one local preview app, enable a [named host service grant](hostServices.md). Neither grant is active by default.

Stop or replace the **whole Compose project**, not an individual worker during a live session. Browser history and profiles are temporary and do not belong in the backup. See the [isolation and recovery details](../container/browser/boundaries.md) and [shared-tab evidence](screenshots/dockerChromium/verification.md).

## Replace or restore a container

Desktop starts a matching stopped project without recreating it. Installing a different Desktop version must not downgrade the database or replace server configuration. To upgrade the server, take a stopped backup, explicitly select the new server tag and its matching Compose configuration, then run `docker compose up -d --wait`. Keep the old image and backup until you have verified the new deployment.

To replace the container at the same version, stop the Compose project cleanly. Keep the host folder bindings and version configuration. Replace the container, then start the project again with the same folders. A bind mount survives container removal. It does not survive accidental deletion, filesystem failure, or a bad migration.

For disaster recovery, restore the matching data and Pi profile backups **together**, while the server is stopped. Recreate the original absolute paths, ownership, and permissions on the recovery host. Start the matching server version first. Check conversation history and provider access before upgrading. Keep backups private: a Pi profile can contain credentials. Do not copy only a running SQLite database or start an old binary against a database upgraded by a newer image.

For rollback to the old native application, stop the container and verify shutdown. Restore the **pre-upgrade** backups, not the current database. Remove only the Docker migration marker created for that data directory and only after the container is stopped. Never remove an active instance's lock or share the same data between two servers.
