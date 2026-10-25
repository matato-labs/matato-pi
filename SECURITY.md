# Configuration, secrets, and access

Phoenix owns application configuration and encrypted secrets. This milestone does not connect Telegram, Discord, or voice services. Saving configuration never starts a connection or sends a message.

## First deployment / upgrading an existing installation

1. Back up the SQLite database before migrating. The configuration migration preserves the existing model and thinking defaults. It replaces the singleton `settings` table with key-value `configuration` rows. Its reverse migration intentionally refuses to discard data; restore a backup instead.
2. Supply `SECRET_KEY_BASE` through deployment secrets, as before. Production also requires `PI_BOT_SECRETS_KEY`, containing one base64-encoded 32-byte random encryption key. There is no keyring file or key version. Do not commit or log the key.
3. Generate the key once without printing it:

   ```sh
   export PI_BOT_SECRETS_KEY="$(openssl rand -base64 32)"
   ```

   Persist this value in your deployment secret manager and supply the same value on every restart. Do not generate a new key at startup. An absent key disables secret editing in development; production fails closed. A malformed or incorrectly sized key prevents startup. Test keys are random and test-only.

   If upgrading from the earlier versioned keyring, supply the base64 key that encrypted the existing rows. The forward migration reencrypts those rows without version metadata, then drops `key_version`. Missing keys, wrong keys, or corrupt ciphertext roll back the entire migration. If rows use different encryption keys, consolidate them under one key using the old deployment before upgrading. Back up the database and all original keys first.
4. Run the existing migration/deployment procedure (`MIX_ENV=prod mix ecto.migrate` when deploying from source).
5. Provision the single administrator privately:

   ```sh
   MIX_ENV=prod mix accounts.provision --email admin@example.com
   ```

   This reads a hidden password prompt. For noninteractive provisioning, use `--password-file /private/password` with a regular owner-only file; remove that file afterward. Passwords must be 12–1024 bytes. Provisioning never overwrites an existing administrator. There is no public registration, password-reset email, or account-management system in this milestone.
6. Sign in at `/login`. All application pages, the dashboard, and development mailbox require authentication. Production cookies require HTTPS; terminate TLS at a trusted ingress. The application permits at most ten password attempts per minute across the single-administrator deployment. Configure additional per-client throttling at the ingress before remote exposure; the in-process budget resets on restart and is not shared across nodes.

The provisioning Mix task starts the application. On an existing deployment this also starts configured automation schedules; run it in a controlled maintenance window, not as a validation step.

## Settings

`/settings` has right-hand navigation on desktop and navigation above the form on small screens:

- **General:** existing execution defaults. Supported keys, defaults, and validation are defined in application code, not arbitrary database metadata. Adding an ordinary setting requires application code but no new column.
- **Secrets:** named key-value credentials. Keys use dotted identifiers such as `service.apiKey`. Values are encrypted with Plug.Crypto's authenticated encryption before persistence, bound to the secret key name. The UI lists names and update times only. Replacement requires a new value; an empty value never erases the existing secret. Deletion is explicit.
- **API access:** create a named machine credential, choose permissions, copy its value once, and revoke it when no longer needed. Only its SHA-256 hash is stored.

Configuration is application-wide, not per-user. Ordinary settings and encrypted secrets use separate tables. Authentication identities and tokens remain relational tables. Settings are read for new executions, so ordinary edits do not require a Phoenix restart.

Secret form submissions are filtered from Phoenix logging. Saved values are never populated back into forms, including after validation failure. There is no HTTP or bridge endpoint for reading secrets. Backend integrations must request only the specific secret they need through the settings context, never pass an unrestricted configuration dump to Pi.

## API clients and the Pi bridge

Existing unauthenticated API clients must now send `Authorization: Bearer TOKEN` on **every** request. Browser session cookies do not authorize API access. Create a separate credential per client under **Settings → API access**:

- `sessions:write`: register an external Pi session.
- `automations:read`: list or inspect automations.
- `automations:write`: create, modify, or delete automations.

API credentials cannot sign into the UI or read stored secrets. Revocation takes effect on the next request. Browser sessions expire after 30 days; logout revokes the current session and disconnects its LiveViews.

Phoenix-launched Pi processes receive a separate random bridge credential and `PI_BOT_BRIDGE_URL`, plus the existing execution/profile identity. The bridge URL is runtime-configured with `PI_BOT_BRIDGE_URL` (default `http://127.0.0.1:$PORT`, where `PORT` defaults to 4000). It must point to this application at a private/local HTTP(S) address. Bundled extensions reject public addresses, embedded URL credentials, and redirects.

Bridge credentials permit only automation read/write operations, matching the existing automation tools' shared application-wide authority. They do not grant session registration, UI access, or secret access. They are held only as hashes in an OTP Registry and are revoked after a run, when an interactive agent terminates, or automatically when the owning process dies. They do not survive an application restart. Profile identity is context, not a per-profile automation authorization boundary.

The launcher strips `SECRET_KEY_BASE`, `PI_BOT_SECRETS_KEY`, the legacy `PI_BOT_SECRETS_KEY_FILE`, the provisioning password-file variable, and conventional Telegram/Discord bot-token variables from Pi and skill-hook child environments. Model credentials and other existing runtime variables are not comprehensively sandboxed.

## Backups and key rotation

Back up the database and encryption key separately with restricted access. Losing the key makes saved secrets unrecoverable. Old backups still require their original keys.

The application uses one encryption key and does not rotate stored secrets automatically. There is no `mix secrets.rotate` task.

To change the key, stop Phoenix, set a new `PI_BOT_SECRETS_KEY` in your deployment secret manager, and restart. Every existing secret then becomes unreadable with the new key. You must replace every secret through Settings or backend provisioning before integrations can use it again. Plan this replacement before changing the key. Empty submissions do not remove old ciphertext. Retain old keys securely while backups still need them.

The encryption key is deployment configuration, not editable through the UI. Changing it requires a restart; ordinary settings and secret replacement do not.

## Isolation boundary

Encryption protects a copied database, not a compromised Phoenix process. A Pi process running as the same OS user may still read the database, deployment files, or other process environments with shell/filesystem tools. Environment filtering is not a sandbox. Before giving agents untrusted input, use separate OS identities/containers and restrictive mounts so Pi cannot read Phoenix's encryption keys, deployment secrets, or application database. Do not claim secret isolation without this deployment boundary.
