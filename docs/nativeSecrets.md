# Native application secrets

Desktop and headless use the same `@napi-rs/keyring` adapter. Actual channel tokens and application secret values live in Windows Credential Manager, macOS Keychain, or Linux Secret Service. SQLite holds names and timestamps, not new secret values. There is no runtime master key, environment-key backend, Electron encryption layer, or kernel-keyring fallback.

```text
settings / channels / authorized getSecret
                 |
          settings service
           /           \
SQLite name index      native OS credential store
```

Linux entries explicitly select `secret-service`. Both desktop and headless need an available session D-Bus and a persistent Secret Service provider with an unlocked collection. Configure the service account's credential session before startup. A process without this session cannot use secrets. Locked, unavailable, ambiguous, and native write failures do not become missing values or plaintext storage. The settings page reports failed reachability checks; secret operations fail with safe guidance. A successful read-only probe does not prove that a collection is unlocked or writable.

The native service namespace contains a SHA-256 digest of the canonical application data directory. Development, production, and custom directories are separate. The existing path rules use `NODE_ENV=PROD` for the production directory and the development directory otherwise. Symlink aliases resolve to the same namespace. Keep the same directory, OS account, and credential store when restarting. Copying or moving only SQLite does not copy the native values. Back up the OS credential store through its supported facilities as well as application metadata. OS-specific credential size limits apply; rejected values are not truncated or stored in a fallback.

Native writes and deletes precede metadata changes. If SQLite fails after a successful native operation, retry the same save or deletion to repair the name index; a name can temporarily be missing or stale. No secret value is copied into SQLite for rollback.

Secret names remain exact, including spaces and Unicode. The native account identifier hashes the name’s exact UTF-16 code units, so platform case folding and attribute limits cannot merge distinct names. SQLite retains the original names. Values are not trimmed or truncated. In Settings, paste multiline values as a whole. They stay masked and read-only; paste a complete replacement or clear the field to enter a new value. Public settings reads return metadata only. The authenticated `getSecret` tool reads one exact name and has no listing operation. As in PR #71, its full plaintext result enters model context and can remain in transcripts. Native storage does not remove this intentional disclosure.

## Explicit migration from the encrypted SQLite vault

Stop all processes using this data directory. Make a secure backup of the database, its SQLite sidecars, the original master key, and `desktop-vault-key.bin` if present. Do not delete or replace the database or key material. Unlock the persistent native credential service.

Restart the same application and data directory with `MATATO_PI_MIGRATE_SECRETS=1`. Supply the original `MATATO_PI_SECRETS_KEY` through your secure environment configuration. Do not put its value in chat, source files, logs, or shell history. Headless migration requires this original key. Electron can instead read its existing `desktop-vault-key.bin` after readiness, under the original OS account and unlocked OS keyring. Electron refuses conflicting environment and desktop keys. If desktop material cannot be unlocked but the original environment key is available, use the headless entry point with the same data directory for migration.

Without the opt-in, pending legacy ciphertext stops startup with recovery guidance. The environment key is read only when opt-in and pending ciphertext both exist. The desktop reader is read-only: it never generates, encrypts, saves, replaces, or removes key material.

Migration authenticates every legacy row before any native writes and preflights all native destinations for conflicts. It copies missing actual values and reads them back. Existing matching values are reused. A conflict never overwrites the native value. A partial write, locked service, failed verification, invalid key, damaged row, or failed SQLite finalization retains every legacy ciphertext row. Successfully copied values remain in the native store; retry uses them idempotently.

Only after all copies pass verification does one SQLite transaction set all pending ciphertext fields to NULL. Names and timestamps remain. No startup worker runs before migration succeeds. The existing desktop key file remains an inert recovery artifact, not a runtime key or a backup of migrated values. Keep secure backups until you verify the migrated installation and its OS credential backup. SQLite backups, free pages, and WAL history can still contain old encrypted bytes; migration does not claim secure erasure.

After success, remove `MATATO_PI_MIGRATE_SECRETS` and the legacy key from the deployment environment. Subsequent startup uses native storage only. If the original key and original Electron material are both lost, this change cannot recover the old values. It never generates a replacement over inaccessible data.

## Packaging and verification

Keep npm optional dependencies enabled: `@napi-rs/keyring` ships target-specific native binaries. The build leaves Node packages external; Electron Forge unpacks native addons. Linux, macOS, and Windows artifacts must be built for their own target architecture. Binary loading does not establish that the destination OS credential service is available or unlocked.

For an opt-in real Linux integration check, run `RUN_NATIVE_KEYRING_INTEGRATION=1 node scripts/checkNativeSecrets.mjs`. It requires a non-root Linux user, `dbus-run-session`, `gnome-keyring-daemon`, and `gdbus`. It uses temporary HOME/XDG directories, a private bus with activation disabled, and synthetic values. It checks process and daemon restart persistence, locked operations, CRUD, and cleanup. It does not check a reboot, a bus restart, or desktop prompts.

Unit and API tests inject isolated synthetic stores. `tests/keyringPackaging.test.ts` loads the real Linux addon with a deliberately invalid private bus and checks failure without fallback. These checks do not access the user's credential store. Separate isolated integration and package smoke results are recorded in the PR; do not treat mocked tests or a Linux binary load as Windows/macOS validation.
