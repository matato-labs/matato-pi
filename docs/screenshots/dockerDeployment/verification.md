# Docker replacement evidence

This run used native Linux x86-64, Docker Engine 29.9.2, Compose 5.6.1, and fresh temporary directories. It did not use an existing user's workspace, credentials, or running application.

## Existing installation to container

1. Built the native server from pre-split commit `4ba6f4c8`. Started it with a temporary production `HOME`, a real Pi CLI, and an isolated local OpenAI-compatible test endpoint. The endpoint returned deterministic replies; this did not contact a commercial provider.
2. Created the **Deployment proof** bot and conversation through the public HTTP API. Submitted `Record stage native.` and observed the Pi-produced assistant message in both the HTTP snapshot and the UI. The test did not insert database rows or fabricate transcript files. [Before migration](native.png).
3. Stopped the native server cleanly and archived both folders. Started the Docker image with the same two absolute directory paths, non-root UID/GID, and `127.0.0.1:46781:46781`. `/api/ready` returned `{"product":"matato-pi","protocol":1,"ready":true}`. With the fixture endpoint in the test server's network namespace, the container reopened conversation `2y3frooXosfl` and completed a second Pi turn.
4. Stopped the server (exit 0, not killed for memory), archived both folders, and ran `docker compose up -d --force-recreate --wait`. Container `dc001aae68cd` was replaced by `15fa19c13970`. The public snapshot still contained both previous replies. The replacement completed a third turn in the same conversation.
5. Removed the test Compose project. Moved both live folders aside. Extracted the stopped backup into the original empty paths and started a new container. The snapshot contained the native and first container replies, not the later replacement reply. A new turn completed after restore. A separate local Brave process displayed the same conversation after another server restart. [After restore](restored.png).

With Desktop closed, a scheduled automation ran in the same Docker deployment. Its own session recorded `origin: automation` and the real Pi process completed the synthetic provider turn. The server was then stopped and the disposable Compose project removed.

The packaged Electron client was also tested from its extracted Debian package in an isolated graphical session, both [locally](packaged-local.png) and through a [private HTTPS connection](packaged-private.png). The [packaged setup screen](packaged-private-setup.png) worked without a local server. Both WS and WSS returned HTTP 101 and delivered a session snapshot. The final packaged client connected with only the test CA in Chromium’s isolated trust store, without `NODE_EXTRA_CA_CERTS` or a certificate bypass. Closing the client left the server ready. Starting a matching stopped project with a different client image setting reused the same container and original image; it did not pull or downgrade it.

The restore used empty directories on the same host, not a second physical machine. These checks cover SQLite, the separately mounted Pi profile, absolute transcript paths, Pi RPC, the provider adapter, and ordinary HTTP/UI access. They do not prove that host executables referenced by personal extensions or credentials in an external keyring migrate into a container.
