import type { ChannelAuthority, Connections } from './authority.ts';

import { createConversationWorker } from './conversations.ts';

import { createDeliveryWorker } from './delivery/index.ts';

import { createAdmissionWorker } from './ingress/admission.ts';

import type { ChannelIngress } from './ingress.ts';

import type { ChannelMessaging } from './messaging.ts';

import { discardLegacyTarget } from './routing.ts';

import type { ChannelMediaWorker, ChannelsDependencies } from './types.ts';

import type { Connection } from './connectionTypes.ts';

import type { Delivery, DeliveryPart } from './delivery/records.ts';

import type { ProviderResult } from './providerTypes.ts';

export class ChannelRuntime {
  private readonly credentials = new Map<number, number>();
  private readonly media: ChannelMediaWorker | undefined;
  private readonly delivery;
  private readonly conversations;
  private readonly admission;
  private timer: ReturnType<typeof setInterval> | undefined;
  private starting: Promise<void> | undefined;
  private stopping: Promise<void> | undefined;
  private stopped = false;
  private cleanupConfirmed = false;
  private scanning = false;

  /**
   * Wires admission, media, conversation and delivery workers for one owner.
   * @param ports - Dependencies and shared domain services.
   */
  constructor(
    private readonly ports: {
      dependencies: ChannelsDependencies;
      authority: ChannelAuthority;
      connections: Connections;
      ingress: ChannelIngress;
      messaging: ChannelMessaging;
    },
  ) {
    const { dependencies: deps, authority, connections, ingress, messaging } = ports;

    this.media = deps.createMedia?.({
      repository: deps.repository,
      token: (connection) => connections.token(connection),
    });
    this.delivery = createDeliveryWorker({
      repository: deps.repository,
      authorize: (delivery) => {
        const connection = authority.deliveryCurrent(delivery);

        if (!connection) return 'revoked';

        return this.credentials.get(connection.id) === connection.epoch ? 'authorized' : 'deferred';
      },
      send: (delivery, part, signal) => this.send(delivery, part, signal),
      now: deps.now,
      onError: deps.onError,
    });
    this.conversations = createConversationWorker({
      repository: deps.repository,
      authorize: (delivery) => authority.authorizeDelivery(delivery),
      ensure: (connection, delivery, part, signal) =>
        this.ensure({ connection, delivery, part, signal }),
      now: deps.now,
    });
    this.admission = createAdmissionWorker({
      repository: deps.repository,
      sessions: deps.sessions,
      authorize: (event) => authority.eventCurrent(event),
      enqueue: (source, bindingId, text) => messaging.enqueue(source, bindingId, text),
      resetBinding: (id, epoch) => ingress.resetBinding(id, epoch),
      reaction: (event, phase) => messaging.reaction(event, phase),
      media: this.media,
      now: deps.now,
    });
  }

  private get repo() {
    return this.ports.dependencies.repository;
  }

  private async send(
    delivery: Delivery,
    part: DeliveryPart,
    signal: AbortSignal,
  ): Promise<ProviderResult> {
    const connection = this.ports.authority.deliveryCurrent(delivery);

    if (!connection) return { state: 'rejected', error: 'stale or revoked route' };

    const token = await this.ports.connections.token(connection);

    if (!token || !this.ports.authority.deliveryCurrent(delivery) || signal.aborted)
      return { state: 'rejected', error: 'credential_unavailable' };

    const provider = this.ports.dependencies.providers[connection.provider];

    return (
      provider.send?.({ connection, token, delivery, part, signal }) ?? {
        state: 'rejected',
        error: 'provider_unavailable',
      }
    );
  }

  private async ensure(request: {
    connection: Connection;
    delivery: Delivery;
    part: DeliveryPart;
    signal: AbortSignal;
  }): Promise<ProviderResult> {
    const { connection, delivery, signal } = request;
    const token = await this.ports.connections.token(connection);

    if (!token || !this.ports.authority.deliveryCurrent(delivery) || signal.aborted)
      return { state: 'rejected', error: 'credential_unavailable' };

    return (
      this.ports.dependencies.providers[connection.provider].ensureConversation?.({
        ...request,
        token,
      }) ?? {
        state: 'rejected',
        error: 'thread_transport_unavailable',
      }
    );
  }

  /**
   * Cancels route-dependent work after a connection loses authority.
   * @param connection - Revoked connection snapshot and generation.
   */
  revoke(connection: Connection) {
    this.credentials.delete(connection.id);
    this.conversations.revoke(connection.id);

    for (const delivery of this.repo.listDeliveries(['awaiting_result', 'awaiting_continuation']))
      if (
        delivery.connection_id === connection.id &&
        delivery.connection_epoch === connection.epoch
      )
        this.repo.updateDelivery(delivery.id, {
          state: 'cancelled',
          error: 'stale_or_revoked_route',
        });

    for (const event of this.repo.listEvents()) {
      if (event.connection_id !== connection.id) continue;
      if (
        ['pending', 'preparing', 'admitting', 'running', 'uncertain', 'media_failed'].includes(
          event.state,
        )
      ) {
        this.repo.updateEvent(event.id, { state: 'cancelled', error: 'stale or revoked route' });
      }
      this.cleanupMedia(event.id);
    }

    void this.delivery.tick().catch(() => this.report('channel_send_stop_failed'));
  }

  /**
   * Cancels pending reply reservations and reclaims incomplete binding media.
   * @param bindingId - Retired binding ID.
   */
  retireBinding(bindingId: number) {
    for (const delivery of this.repo.listDeliveries(['awaiting_result', 'awaiting_continuation']))
      if (delivery.binding_id === bindingId)
        this.repo.updateDelivery(delivery.id, {
          state: 'cancelled',
          error: 'stale_or_revoked_route',
        });

    for (const event of this.repo.listEvents())
      if (event.binding_id === bindingId) this.cleanupMedia(event.id);
  }

  private cleanupMedia(eventId: number) {
    void this.media?.cleanup?.(eventId).catch(() => this.report('channel_cleanup_failed'));
  }

  private report(code: string) {
    this.ports.dependencies.onError?.(new Error(code));
  }

  private async preflight() {
    for (const connection of this.repo.listConnections()) {
      if (connection.state !== 'connected') {
        this.credentials.delete(connection.id);
        continue;
      }

      const token = await this.ports.connections.token(connection);

      if (token) this.credentials.set(connection.id, connection.epoch);
      else this.credentials.delete(connection.id);
    }
  }

  /**
   * Rechecks credentials and runs one scan of each worker pool.
   * @returns Resolves after the scan's worker requests finish.
   * @throws {Error} If storage, session refresh or worker execution fails.
   */
  async tick(): Promise<void> {
    if (this.stopped) return;
    await this.preflight();
    await this.ports.messaging.refreshTurns();
    await Promise.all([this.conversations.tick(), this.admission.tick(), this.delivery.tick()]);
  }

  private async scan() {
    if (this.scanning || this.stopped) return;
    this.scanning = true;

    try {
      await this.preflight();
      await this.ports.messaging.refreshTurns();
      // Worker pools own in-flight requests. A stalled send must not hold the next admission scan.
      void this.conversations.tick().catch(() => this.report('channel_thread_failed'));
      void this.admission.tick().catch(() => this.report('channel_admission_failed'));
    } finally {
      this.scanning = false;
    }
  }

  /**
   * Reconciles interrupted acknowledgments, worker state and reply reservations.
   * @returns Resolves after recovery completes.
   * @throws {Error} If persistence or a worker's recovery fails.
   */
  async recover() {
    for (const connection of this.repo.listConnections())
      discardLegacyTarget(this.repo, connection);

    for (const event of this.repo.listEvents())
      if (event.interaction_ack_state === 'sending')
        this.repo.updateEvent(event.id, { interaction_ack_state: 'uncertain' });

    this.conversations.recover();
    await this.media?.recover();
    await this.admission.recover();
    this.delivery.recover();
    await this.ports.messaging.refreshTurns();
  }

  private async resume() {
    await this.recover();

    for (const connection of this.repo.listConnections()) {
      if (this.stopped) return;
      if (!connection.enabled || connection.state !== 'connected') continue;

      try {
        await this.ports.connections.resume(connection);
      } catch {
        this.report('channel_resume_failed');
      }
    }

    if (this.stopped) return;
    await this.preflight();
    if (this.stopped) return;
    await this.delivery.start();
    this.timer = setInterval(() => {
      void this.scan().catch(() => this.report('channel_scan_failed'));
    }, 1000);
    this.timer.unref();
  }

  /**
   * Recovers durable work, resumes adapters and starts background scans.
   * @returns Shared startup promise.
   * @throws {Error} If prior shutdown is unconfirmed or startup fails.
   */
  start(): Promise<void> {
    if (this.stopped && !this.cleanupConfirmed) throw new Error('channel_stop_unconfirmed');
    this.ports.connections.open();
    if (this.starting) return this.starting;
    this.stopped = false;
    this.cleanupConfirmed = false;
    this.stopping = undefined;
    this.starting = this.resume();

    return this.starting;
  }

  /**
   * Stops adapters and workers and confirms cleanup before restart.
   * @returns Shared shutdown promise.
   * @throws {Error} If provider or worker shutdown cannot be confirmed.
   */
  stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);

    return (this.stopping ??= this.shutdown().catch((error) => {
      this.stopping = undefined;
      throw error;
    }));
  }

  private async shutdown() {
    const results = await Promise.allSettled([this.ports.connections.close(), this.stopWorkers()]);

    if (results.some((result) => result.status === 'rejected'))
      throw new Error('channel_stop_unconfirmed');
    this.credentials.clear();
    this.starting = undefined;
    this.cleanupConfirmed = true;
  }

  private async stopWorkers() {
    await this.starting?.catch(() => {});
    clearInterval(this.timer);

    const results = await Promise.allSettled([
      this.admission.stop(),
      this.conversations.stop(),
      this.delivery.stop(),
      this.media?.stop(),
    ]);

    if (results.some((result) => result.status === 'rejected'))
      throw new Error('channel_worker_stop_unconfirmed');
  }

  /**
   * Drains only work whose durable rows were cancelled for deletion.
   * @param scope - Event and delivery IDs selected by the deletion repository.
   * @returns Resolves after related workers and transports settle.
   * @throws {Error} If related worker persistence or media cleanup fails.
   */
  async drainCancelled(scope: { eventIds: Array<number>; deliveryIds: Array<number> }) {
    await Promise.all([
      this.admission.cancel(scope.eventIds),
      this.conversations.cancel(scope.deliveryIds),
      this.delivery.cancel(scope.deliveryIds),
      ...scope.eventIds.map((id) => this.media?.cleanup?.(id)),
    ]);
  }

  /**
   * Drains current preparation and admission work, then scans outbound sends.
   * @returns Resolves after the ordered worker passes complete.
   * @throws {Error} If credential checks, persistence or a worker fails.
   */
  async flush() {
    await this.tick();
    await this.media?.flush();
    await this.admission.flush();
    await this.conversations.tick();
    await this.admission.flush();
    await this.preflight();
    await this.delivery.tick();
  }
}
