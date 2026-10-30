# Inbound media wiring

Bootstrap supplies the concrete adapter; channel domain code only uses its lifecycle port:

```ts
import { createChannelMedia } from './channel/ingress/mediaBridge.js';

createMedia: ({ repository, token }) =>
  createChannelMedia({
    repository,
    token,
    root: mediaRoot,
  });
```

`createChannelMedia({repository: ChannelsRepository, root: string,
token(connection: Connection): Promise<string | null>})` returns:

- `prepare(id: number): Promise<void>` — reserves and launches, without waiting for a download. Busy/already-reserved/stale events are left for the ingress scanner.
- `recover(): Promise<void>` — aborts this owner's jobs, marks interrupted preparations `media_failed`, retries cleanup, and permits new work. Call before scanning after startup.
- `flush(): Promise<void>` — waits for the current jobs and reports sanitized persistence failures.
- `stop(): Promise<void>` — fences new work and performs interruption recovery; another `recover` permits work again.
- `cleanup(id: number): Promise<void>` — reclaims false candidate markers and clears stale prepared input. Retained true markers and their files remain conversation history after cancellation, revocation, reset and restart. Call for every event of a revoked connection to reclaim incomplete work without deleting retained documents. It aborts active stale jobs without waiting for a stalled transport.

One media owner/backend process per database and media root is required. Recovery is not a competing-process lock. Successful document ownership remains after admission clears `prepared_input`; do not delete those files merely because the event was queued or completed.

## Lower-level exports

- `createMediaWorker(dependencies: MediaWorkerDependencies): MediaWorker` in `mediaWorker.ts`. `prepare(id)` returns `{ok: true}` or `{error: 'busy' | 'already_reserved' | 'forbidden_or_stale'}` synchronously. Other methods are async. Repository operations and authority checks are synchronous and transactional; registration must commit before file creation. No SQL implementation is included here.
- `createMediaStore(root: string): MediaFiles` in `mediaStore.ts`. File operations are bounded and synchronous to serialize quotas/exclusive creation within one backend. The root and ancestors must not be symlinks; the directory is owner-private, files are exclusive and private, reads reject symlinks/hardlinks/nonregular files, deletion only accepts opaque IDs.
- `createMediaTransport({getToken, resolve?, request?}): MediaTransport` in `mediaTransport.ts`. `getToken(connectionId, connectionEpoch)` must return credentials for **that epoch**, never replacement credentials. The bridge also fences secret-reference/fingerprint/bot-identity changes while credentials are read. Optional DNS/HTTPS injection exists for offline tests; bootstrap normally only supplies `getToken`.
- `prepareMediaInput(options: MediaPreparation)` in `mediaIngress.ts` is a lower-level operation requiring a durable registration callback and an owning worker to reclaim false markers on failure.

The Node transport allows exact HTTPS Discord attachment origins and Telegram bot API/file paths, refuses redirects/retries/compression, rejects private/reserved DNS results (including mixed answers), pins lookup to the vetted public address, checks the socket address, verifies TLS hostname/certificates, and honors abort. Telegram `getFile` JSON is capped at 32 KiB. Each request revalidates epoch-pinned credentials; no credentials enter persisted payloads or failure messages.

## Persisted compatibility and bounds

- `prepared_input`: `{message, images?: [{type: 'image', data: base64, mimeType}]}`.
- `media_artifacts`: `{opaqueId: boolean}`; false means a registered candidate, true means successfully retained. Failed deletions retain false markers for recovery.
- Artifact descriptor: `{id, size, content_type, filename}`. IDs are 24 random bytes encoded as 32 base64url characters; disk files have no extension. Filenames and MIME hints supplied by providers never determine storage paths or classification.
- Document message suffix: `\n[Private attachment path: <JSON-quoted absolute path>; <sniffed MIME>; <size> bytes]`.
- Two jobs, 45-second overall deadline, 15-second per-download deadline; at most four attachments and 10,000,000 combined bytes; PNG/JPEG/WebP up to 5,000,000 bytes inline. GIFs/larger images/documents remain files. Quotas are 100,000,000 retained bytes and 1,000 files, including preexisting regular files.
- Telegram attachment JSON retains `file_id`, `kind`, `channel_id`, `message_id`; Discord retains `provider`, `id`, `url`, `channel_id`, `message_id`. Routed Discord threads validate against `source_channel_key`.

## Limits and verification

Node cancellation is cooperative rather than OTP process termination. The native adapter destroys sockets on abort; an injected adapter must honor cancellation to avoid keeping external resources alive. Late completion cannot publish input or write files. Storage assumes a backend-owned directory, not a hostile same-UID process racing filesystem renames; quotas are not coordinated across backend processes. File safety has been exercised on Linux, not Windows/Electron packaging.

Tests in `tests/channels/media/` use temporary real files, real SQLite for bridge contracts, fake downloads, and injected unconnected HTTP streams. HTTPS tests explicitly forbid `Socket.connect`. No real credentials or provider sends are needed.
