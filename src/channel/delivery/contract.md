# Delivery worker integration contract

`createDeliveryWorker(dependencies)` from `./index.js` exports `start()`, `stop()`, `tick()` and synchronous `recover()`. One worker owns the repository. `tick()` waits for that scan's bounded sends; `start()` scans on a 1-second timer without waiting for transport. Stop aborts active sends, durably records uncertainty, and waits for persistence, not uncooperative transport promises. A failed repository operation faults the worker; instantiate a new worker after fixing storage. `recover()` refuses to run while sends are active.

The engine imports shared `Delivery`, `DeliveryPart`, `Connection`, and `ProviderResult` unchanged. All persistence remains synchronous and transactional.

Repository methods required (existing `ChannelsRepository` signatures):

- `transaction`, `listDeliveries(states?)`, `getDelivery`, `updateDelivery`.
- `getConnection`, `updateConnection` (connection-wide `next_attempt_at`).
- `getBinding`, `listBindings` (epoch and verified explicit-route fencing).

Injected ports:

- `authorize(delivery): "authorized" | "deferred" | "revoked"`, synchronous. Verify cached pinned credential/destination authority. Called before claiming an attempt, again immediately before transport, and while scanning active sends. Async credential lookup belongs to parent preflight/cache and `send`.
- `send(delivery, part, signal): Promise<ProviderResult>`, one request, **no internal retries**, using pinned credentials, freshly rechecked before network dispatch. Never substitute a replacement token. Obey `AbortSignal`; thrown errors/timeouts are uncertain, never retried. Return only safe diagnostic codes, not HTTP bodies/tokens.
- Optional `now(): Date`, `onError(error: Error): void`. Error callbacks receive only `delivery_worker_failed`, never exception bodies.

Durability: persist a sending part and appended attempt BEFORE transport; transactionally finish attempt, receipt, multipart cursor, and any connection cooldown. Interrupted sending parts/attempts become uncertain on recovery and cannot replay. Known receipts and prior attempts survive restart. Rate limits use the greater of provider retry-after and exponential 1–60 second backoff; retain a longer existing connection cooldown. Ambiguous transport/server outcomes are never retried.

Ordering: connection ID plus physical provider/destination identity (including Discord direct-channel/thread aliases), independent of credential fingerprint or epoch. An uncertain message blocks later messages on the same connection after rotation/reset, but never blocks another bot connection at that destination. Lifecycle reactions have a separate queue (maximum 2 of 8 active sends); uncertain reactions and reaction rate limits do not stall messages or terminal reactions.

Dispatch explicit/action/information/direct-channel reply sends, Discord uploads, and provider-appropriate lifecycle reactions. Reject automatic automation forwarding and native actions before transport. **Skip `purpose=conversation` entirely, including recovery**: parent owns exact-thread creation/reconciliation. This engine does not build outbox entries, inspect assistant events, or enqueue reactions itself.
