# Give bots access to one service on the Docker host

Use this opt-in setup for a service such as `catalog`, a streamable HTTP MCP server at `http://127.0.0.1:18341/mcp`. **Host means the machine that runs Docker Engine.** Connecting Desktop from a laptop to a server on a VPS does not expose a laptop service to that server.

```text
bot → server loopback :18341 → relay → private Unix socket → host loopback :18341 → catalog
```

The catalog grant changes only the server network namespace. The browser has separate loopback and no catalog socket mount. The host does not open a new TCP listener. The socket connects to one fixed loopback port, selected by the operator when starting the systemd socket unit. Clients cannot select another destination. Every process in the server container can reach the **entire selected service**, not just `/mcp`. Choose a dedicated service you trust. Do not select a command runner, forward proxy, Docker API, or app whose other operations you would not grant to bots. The relay does not add authentication, filter MCP tools, or change existing network egress.

## Enable catalog

Run these commands **on the Docker host**, from the [deployment files for the installed image](dockerDeployment.md#start-a-headless-server). A matching source checkout works too. Use native Linux Docker Engine with Compose, a systemd user manager, and `/usr/lib/systemd/systemd-socket-proxyd`. The example assumes a non-root host user whose numeric UID and GID map unchanged into the relay. Docker Desktop, rootless Docker, and remapped UIDs are not covered. Do not fix permission failures by opening the socket to all users.

1. Configure your service to listen on **host `127.0.0.1:18341` only**. Use a port dedicated to this app. If its port differs, replace `18341` in the catalog overlay settings and commands below. The server-side port must be free, must not be Matato's own port, and must not be published. Keep the service's Host and Origin checks enabled.
2. Install the user units. Do not install them as root. These units do not install or start the host application.

   ```bash
   units="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
   install -d "$units"
   install -m 0644 deploy/hostServices/matato-host@.{socket,service} "$units/"
   systemctl --user daemon-reload
   systemctl --user enable --now matato-host@18341.socket
   stat -c '%a %u:%g %n' "$XDG_RUNTIME_DIR/matato-host-18341"{,/service.sock}
   ```

   Expect a `700` directory and a `600` socket owned by your UID. The proxy starts on the first connection. For unattended hosting, arrange for the user manager and host app to run while logged out. After the runtime directory is replaced, recreate the relay to mount the new directory.

3. Use the same `compose.yaml`, image version, project name, port, UID/GID, and absolute data/Pi paths as the [existing server deployment](dockerDeployment.md). Export its Compose variables first. Do not start a second project against the same data. The commands below use Bash.

   ```bash
   export MATATO_UID="$(id -u)" MATATO_GID="$(id -g)"
   compose=(docker compose -p matato-pi -f compose.yaml)
   catalog=("${compose[@]}" -f deploy/hostServices.compose.yaml --profile host-catalog)
   "${catalog[@]}" config -q
   "${catalog[@]}" up -d --no-deps catalog-mcp-relay   # server already running
   ```

   Only the relay mounts the socket directory, read-only. Use the same overlay when managing the stack. When replacing `server`, recreate `catalog-mcp-relay` with it to attach to the new network namespace. Before a Desktop-managed replacement that uses only the base file, remove the relay and re-enable it afterward.

4. Register this endpoint **inside the Matato workspace**, not in Desktop's environment or a personal Pi profile:

   ```bash
   "${catalog[@]}" exec server sh -ec 'cd "$MATATO_DATA_DIR/workspace" && pi mcp add --local catalog --url http://127.0.0.1:18341/mcp'
   ```

   Restart the bot session. Matato starts Pi with approval for this workspace. A standalone `pi mcp list` ignores project entries unless the workspace is trusted. For an ordinary HTTP application, give the bot the corresponding `http://127.0.0.1:18341/...` URL instead. No MCP entry is needed.

## Disable catalog

```bash
# If registered:
"${catalog[@]}" exec server sh -ec 'cd "$MATATO_DATA_DIR/workspace" && pi mcp remove --local catalog'
"${catalog[@]}" rm --stop --force catalog-mcp-relay
systemctl --user disable --now matato-host@18341.socket
```

Restart affected bot sessions. Omit the disabled profile from future `up` commands. This does not stop or change the host application.

## Optional: give Chromium one preview app

The preview grant is independent of catalog. It works for all Chromium workers behind the browser gateway. Its reserved URL is **`http://preview.matato.invalid/`**; no DNS entry is needed. The gateway recognizes only that exact hostname on port 80. It connects to a *different* fixed socket for the preview app. The worker keeps `network_mode: none` and receives no host mount.

1. Bind your dedicated HTTP preview app to host `127.0.0.1:18342`. It must accept the Host `preview.matato.invalid`; use relative asset URLs. Any page in any Matato browser session can attempt requests to this app while the grant is active. Use an app suitable for that access, not an administrative dashboard, multi-service proxy, or personal session. Keep its origin and request protections. Do not mount the catalog socket here.
2. Install the user unit templates as above. Before starting **only this instance**, install its permissions drop-in. The host directory remains `0700`. The gateway gets only the socket inode, read-only, with the owner's supplemental GID. This also works if the gateway UID differs from the host UID.

   ```bash
   install -D -m 0644 deploy/hostServices/previewAccess.conf \
     "$units/matato-host@18342.socket.d/10-access.conf"
   systemctl --user daemon-reload
   systemctl --user enable --now matato-host@18342.socket
   stat -c '%a %u:%g %n' "$XDG_RUNTIME_DIR/matato-host-18342"{,/service.sock}
   # Expect 700 for the directory, 660 for the preview socket (not the catalog socket).
   ```

3. Use your running browser deployment, its project name, and its normal environment. Close active browser sessions before recreating the gateway. This example does not need the catalog overlay.

   ```bash
   browser=(docker compose -p matato-pi -f compose.yaml)
   preview=("${browser[@]}" -f deploy/hostPreview.compose.yaml)
   "${preview[@]}" config -q
   "${preview[@]}" up -d --no-deps --force-recreate browser-gateway
   ```

   Open `http://preview.matato.invalid/` in the **server-side browser tab**. Do not use the Desktop machine's browser or the host's `127.0.0.1` address. The preview URL accepts HTTP on port 80 only. It does not grant ports 443, 18341, or 18342, nor private DNS aliases. Recreate the gateway if the host socket is replaced: the file mount refers to the previous inode.

4. To revoke preview, remove its overlay and recreate the gateway. Keep the catalog profile for other services if you use it.

   ```bash
   "${browser[@]}" up -d --no-deps --force-recreate browser-gateway
   systemctl --user disable --now matato-host@18342.socket
   ```

## End-to-end result

The [Desktop capture](screenshots/hostServices/desktop.png) shows an installed client connected to the integrated Docker stack. A real Pi session, driven by a deterministic test provider, opened the preview app on the host. Chromium rendered its JavaScript and streamed the tab to Desktop. The same Pi turn invoked the host MCP tool `mcp__catalog__catalog_version` and returned revision 7. Both host apps listened only on loopback. The run used Compose files extracted from the tested image, not a local override of the server code.

## Availability and isolation checks

A socket can exist even if the host app is stopped. On failure check the app, the socket owner and mode, `systemctl --user status matato-host@18341.{socket,service}`, then `"${catalog[@]}" logs catalog-mcp-relay`. Do not open the host app to the LAN to fix a relay error.

On native Linux Docker Engine 29.9.2 / Compose 5.6.1, the non-root server image and its Pi 1.7 client used fresh data and a disposable trusted workspace. `pi mcp list --json` reported `catalog` as `connected`, scope `project`, with the synthetic host service's `catalog_version` tool. A separate transport check exercised two live loopback HTTP services and non-root probe containers. Server loopback reached port 18341 but not the adjacent host service at 18342. The browser probe could reach neither `127.0.0.1:18341` nor `server:18341`.

The host socket had mode `0600` in a `0700` directory. A different non-root UID in the relay container received `Permission denied`. Inspection showed no published relay ports, a read-only mount, zero effective capabilities and `NoNewPrivs: 1`. Stopping the user socket broke the catalog request while `/api/ready` still reported `ready: true`. Restarting it restored access. Replacing the server and relay together also restored access.

With the separate preview grant, sandboxed Chromium in **both** `network_mode: none` replicas rendered a JavaScript-generated marker from the synthetic host app. Both workers still denied `preview.matato.invalid:443`, `preview.matato.invalid:18342`, direct loopback, `server:18341`, and a DNS alias mapped to loopback. Removing the preview overlay denied `preview.matato.invalid:80` in both replicas again. A different UID with the gateway's supplemental group could connect to the `0660` preview socket but not the `0600` socket. No personal apps, host commands, or credentials were used as integration targets. These checks do not cover model tool selection or third-party host apps.
