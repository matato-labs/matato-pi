# Private access through Tailscale

Start the desktop with `piBot --tailscale`, or run the web interface without a display:

```sh
piBot backend --tailscale
```

The flag reads `tailscale status --json` and sets `PI_BOT_EXTERNAL_ORIGIN` for this process to `https://<Tailscale DNS name>:<PORT>`. `PORT` defaults to `4000`. The flag overrides an existing `PI_BOT_EXTERNAL_ORIGIN`. Tailscale must be installed, running, and signed in. Discovery failures stop startup rather than silently disabling remote access.

Configure Tailscale Serve separately. For the default port:

```sh
tailscale serve --bg --https=4000 http://127.0.0.1:4000
```

Open `https://<Tailscale DNS name>:4000` on a device in your tailnet, or save that exact origin in the desktop remote connection settings. The HTTPS port must match `PORT`. If your proxy uses a different external port or hostname, omit `--tailscale` and set `PI_BOT_EXTERNAL_ORIGIN` explicitly instead.

The backend still binds only to `127.0.0.1`. The flag does not configure Serve, start Tailscale, add login protection, or enable public access. Keep access limited to trusted devices with Tailscale access rules. Do not enable Tailscale Funnel.
