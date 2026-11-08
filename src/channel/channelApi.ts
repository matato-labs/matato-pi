import type { ChannelIngress } from './ingress.ts';

import type { ChannelMessaging } from './messaging.ts';

import type { ChannelRuntime } from './runtime.ts';

import type { Connections } from './authority.ts';

import type { ChannelsRepository } from './types.ts';

function lifecycleApi(runtime: ChannelRuntime) {
  return {
    /**
     * Recovers work, resumes adapters and starts background scans.
     * @returns Shared startup promise.
     * @throws {Error} If prior cleanup is unconfirmed or startup fails.
     */
    start: () => runtime.start(),

    /**
     * Stops adapters and workers and confirms cleanup.
     * @returns Shared shutdown promise.
     * @throws {Error} If shutdown cannot be confirmed.
     */
    stop: () => runtime.stop(),

    /**
     * Closes the owner using the same shutdown path as stop.
     * @returns Shared shutdown promise.
     * @throws {Error} If shutdown cannot be confirmed.
     */
    close: () => runtime.stop(),

    /**
     * Runs credential preflight and one pass of all worker pools.
     * @returns Resolves after the current worker pass.
     * @throws {Error} If preflight, persistence or worker execution fails.
     */
    tick: () => runtime.tick(),

    /**
     * Reconciles interrupted acknowledgments, media, admissions and sends.
     * @returns Resolves after recovery.
     * @throws {Error} If persistence or worker recovery fails.
     */
    recover: () => runtime.recover(),

    /**
     * Drains current media and admission work before scanning outbound sends.
     * @returns Resolves after ordered worker passes.
     * @throws {Error} If persistence or worker execution fails.
     */
    flush: () => runtime.flush(),

    /**
     * Cancels and drains only the selected deletion work.
     * @param scope - Already-cancelled event and delivery IDs.
     * @returns Resolves before the owner is tombstoned; durable data remains intact.
     * @throws {Error} If related worker cleanup fails.
     */
    drainCancelled: (scope: { eventIds: Array<number>; deliveryIds: Array<number> }) =>
      runtime.drainCancelled(scope),
  };
}

function ingressApi(ingress: ChannelIngress) {
  return {
    /**
     * Authorizes, prepares and deduplicates an incoming event.
     * @param id - Owning connection ID.
     * @param epoch - Adapter's pinned connection generation.
     * @param incoming - Normalized provider event.
     * @returns Existing duplicate or newly persisted event.
     * @throws {Error} If route authority, provider preparation or validation fails.
     */
    receiveEvent: ingress.receiveEvent.bind(ingress),

    /**
     * Retires a binding and creates its next generation without deleting history.
     * @param id - Binding to replace.
     * @param expectedEpoch - Required current generation.
     * @returns Replacement active binding.
     * @throws {Error} If the binding is missing or stale.
     */
    resetBinding: ingress.resetBinding.bind(ingress),
  };
}

function messageApi(messaging: ChannelMessaging) {
  return {
    /**
     * Lists unique active destinations with usable credentials.
     * @returns Authorized binding destinations.
     */
    messageDestinations: messaging.messageDestinations.bind(messaging),

    /**
     * Queues an explicit idempotent message to a verified route.
     * @param caller - Caller identity that scopes request keys and status access.
     * @param requestKey - Stable caller-scoped request identity.
     * @param destination - Exact connection and provider route.
     * @param text - Nonblank message within the UTF-8 byte limit.
     * @returns Existing matching or newly persisted delivery.
     * @throws {Error} If invalid, forbidden, stale or the request key conflicts.
     */
    sendMessage: messaging.sendMessage.bind(messaging),

    /**
     * Reads the status of a caller-owned explicit message.
     * @param caller - Original caller identity.
     * @param id - Delivery ID.
     * @returns Caller-owned delivery.
     * @throws {Error} If missing or owned by another caller.
     */
    messageStatus: messaging.messageStatus.bind(messaging),

    /**
     * Runs a status or send action for the active session turn.
     * @param context - Session identity and runtime generation.
     * @param action - Requested status or send operation.
     * @returns Route status or queued delivery identity and state.
     * @throws {Error} If unsupported, unbound, invalid or unauthorized.
     */
    performAction: messaging.performAction.bind(messaging),

    /**
     * Reads current route status or a delivery pinned to that route.
     * @param context - Session identity and runtime generation.
     * @param deliveryId - Optional delivery ID; omit for route status.
     * @returns Authorized route or delivery status.
     * @throws {Error} If session authority fails or the delivery is not on this binding.
     */
    channelStatus: messaging.channelStatus.bind(messaging),
  };
}

function turnApi(messaging: ChannelMessaging) {
  return {
    /**
     * Reserves queued replies and settles already pinned turn output.
     * @param turn - Session turn lifecycle notification.
     * @returns Resolves after durable reservation updates.
     * @throws {Error} If reply construction or persistence fails.
     */
    completeTurn: messaging.completeTurn.bind(messaging),

    /**
     * Pins a delegated result to its source route before dispatch.
     * @param key - Stable continuation source key.
     * @param sourceTurn - Source turn whose route must be retained.
     */
    reserveContinuation: messaging.reserveContinuation.bind(messaging),
  };
}

function connectionApi(connections: Connections) {
  return {
    /**
     * Creates or updates a disconnected connection after validation.
     * @param input - Configuration fields and optional existing connection ID.
     * @returns Saved connection.
     * @throws {Error} If closed, connected, missing or invalid.
     */
    configureConnection: connections.configure.bind(connections),

    /**
     * Saves provider credentials and routing, then connects the integration.
     * @param provider - Provider integration.
     * @param suppliedToken - New token, or blank to retain the stored credential.
     * @param ids - Exact allowed sender identities.
     * @param targetChannelId - Ignored legacy target argument.
     * @returns Verified connected integration.
     * @throws {Error} If validation, secret storage, provisioning or connection fails.
     */
    saveIntegration: connections.save.bind(connections),

    /**
     * Verifies bot identity and starts a new connection generation.
     * @param id - Configured connection ID.
     * @returns Connected record.
     * @throws {Error} If configuration, identity verification or startup fails.
     */
    connect: connections.connect.bind(connections),

    /**
     * Revokes route authority and stops owned provider adapters.
     * @param id - Connection ID.
     * @returns Resolves after adapter shutdown.
     * @throws {Error} If missing, closed or shutdown is unconfirmed.
     */
    disconnect: connections.disconnect.bind(connections),
  };
}

function statusApi(repo: ChannelsRepository) {
  return {
    /**
     * Lists stored provider connections.
     * @returns Current connection records.
     */
    listConnections: repo.listConnections,

    /**
     * Lists current and historical route bindings.
     * @param connectionId - Optional owning connection filter.
     * @returns Matching bindings.
     */
    listBindings: repo.listBindings,

    /**
     * Lists recent deliveries in reverse repository order.
     * @param limit - Requested count, clamped from 1 to 100; defaults to 50.
     * @returns Most recent matching delivery records.
     */
    listDeliveries: (limit = 50) =>
      repo
        .listDeliveries()
        .reverse()
        .slice(0, Math.min(100, Math.max(1, limit))),

    /**
     * Looks up a stored connection.
     * @param id - Connection ID.
     * @returns Connection, or undefined when missing.
     */
    status: repo.getConnection,

    /**
     * Looks up a stored delivery and its attempts.
     * @param id - Delivery ID.
     * @returns Delivery, or undefined when missing.
     */
    deliveryStatus: repo.getDelivery,
  };
}

/**
 * Assembles the documented channel facade without opening provider adapters.
 * @param ports - Worker lifecycle, ingress, messaging, connection owner and status storage.
 * @returns Complete channel API with bound domain methods.
 */
export function createChannelApi(ports: {
  runtime: ChannelRuntime;
  ingress: ChannelIngress;
  messaging: ChannelMessaging;
  connections: Connections;
  repository: ChannelsRepository;
}) {
  const { runtime, ingress, messaging, connections, repository } = ports;

  return {
    ...lifecycleApi(runtime),
    ...ingressApi(ingress),
    ...messageApi(messaging),
    ...turnApi(messaging),
    ...connectionApi(connections),
    ...statusApi(repository),
  };
}
