import { createHash, randomUUID } from 'node:crypto';

import { ChannelError } from './types.ts';

import type {
  Binding,
  ChannelTurn,
  ChannelsRepository,
  CompletedChannelTurn,
  Destination,
  SessionContext,
} from './types.ts';

import type { ChannelEvent } from './eventTypes.ts';

import type { Connection, Provider } from './connectionTypes.ts';

import type { Delivery } from './delivery/records.ts';

import { buildDelivery, destinationSnapshot } from './outbox.ts';

import type { DeliverySource, Route } from './outbox.ts';

import type { ChannelAuthority } from './authority.ts';

import { channelResultText } from './ingress/admissionResult.ts';

type ReplyRoute = Pick<
  Delivery,
  'connection_id' | 'binding_id' | 'connection_epoch' | 'binding_epoch' | 'destination'
>;

const defaultReplyKinds = ['web', 'automation', 'automation_result', 'webhook', 'bot_message'];

function turnKey(turn: CompletedChannelTurn) {
  return turn.source_kind === 'bot_result' ? turn.source_key : `turn:${turn.id}`;
}

export type ChannelAction =
  | { action: 'status' }
  | { action: 'send'; text: string; request_key?: string; destination?: string }
  | { action: string };

function routeFrom(destination: Destination): Route {
  return {
    channel_key: destination.channel_key,
    guild_key: destination.guild_key ?? '',
    thread_key: destination.thread_key ?? '',
  };
}

function validBytes(value: string, maximum: number) {
  return Buffer.byteLength(value) <= maximum;
}

function validateMessage(destination: Destination, text: string, requestKey: string) {
  if (!requestKey || !validBytes(requestKey, 200)) throw new ChannelError('invalid_message');
  if (!text.trim() || !validBytes(text, 16_000)) throw new ChannelError('invalid_message');
  validateDestination(destination);
}

function validateDestination(destination: Destination) {
  if (!Number.isSafeInteger(destination.connection_id) || destination.connection_id <= 0)
    throw new ChannelError('invalid_message');
  if (
    !destination.channel_key ||
    !Object.values(routeFrom(destination)).every((value) => validBytes(value, 200))
  )
    throw new ChannelError('invalid_message');
}

function reactionOperations(provider: Provider, phase: 'start' | 'success' | 'failure') {
  const emoji = { start: '👀', success: '👍', failure: '👎' }[phase];

  if (provider === 'telegram') return [{ operation: 'reaction_set', emoji }];
  if (phase === 'start') return [{ operation: 'reaction_add', emoji }];

  return [
    { operation: 'reaction_remove', emoji: '👀' },
    { operation: 'reaction_add', emoji },
  ];
}

export class ChannelMessaging {
  /**
   * Creates the durable messaging API with shared route authorization.
   * @param ports - Repository and channel authority.
   */
  constructor(readonly ports: { repository: ChannelsRepository; authority: ChannelAuthority }) {}

  private get repo() {
    return this.ports.repository;
  }

  /**
   * Enqueues one idempotent send on an active binding.
   * @param source - Stable source key, purpose and optional expected generation.
   * @param bindingId - Binding that owns the destination.
   * @param text - Nonempty message to split into provider-sized parts.
   * @returns Existing or newly persisted delivery.
   * @throws {ChannelError} If the binding is inactive, stale or the payload is invalid.
   */
  async enqueue(source: DeliverySource, bindingId: number, text: string): Promise<Delivery> {
    const binding = this.repo.getBinding(bindingId);
    const connection = binding && this.repo.getConnection(binding.connection_id);

    if (!connection || !binding || binding.state !== 'active')
      throw new ChannelError('inactive_binding');
    if (!(await this.ports.authority.ports.connections.token(connection)))
      throw new ChannelError('inactive_binding');
    this.assertBinding(source, connection, binding);

    return this.repo.transaction(
      () =>
        this.repo
          .listDeliveries()
          .find(
            (delivery) =>
              delivery.source_key === source.key && delivery.connection_id === connection.id,
          ) ??
        this.repo.insertDelivery(buildDelivery(source, connection, binding, ['send', { text }])),
    );
  }

  private assertBinding(source: DeliverySource, connection: Connection, binding: Binding) {
    if (
      source.expected_binding_epoch !== undefined &&
      source.expected_binding_epoch !== binding.epoch
    )
      throw new ChannelError('stale_binding_epoch');
    if (
      !this.ports.authority.bindingCurrent(
        connection,
        this.repo.getBinding(binding.id),
        binding.epoch,
      )
    )
      throw new ChannelError('inactive_binding');
  }

  /**
   * Reserves queued replies and settles previously pinned turn output.
   * @param turn - Session turn lifecycle notification.
   * @returns Resolves after updating the durable reply reservation.
   * @throws {ChannelError} If completed output cannot form a valid delivery.
   */
  async completeTurn(turn: CompletedChannelTurn): Promise<void> {
    if (![...defaultReplyKinds, 'channel', 'bot_result'].includes(turn.source_kind)) return;

    const key = turnKey(turn);

    if (!key) return;
    // Reserve synchronously before the session dispatcher can start Pi.
    if (turn.status === 'queued' && defaultReplyKinds.includes(turn.source_kind))
      this.reserveTurn(turn, key);

    const delivery = this.repo.listDeliveries().find((item) => item.source_key === key);

    if (delivery) this.settleTurn(delivery.id, turn);
  }

  private reserveTurn(turn: CompletedChannelTurn, key: string) {
    this.repo.transaction(() => {
      if (this.repo.listDeliveries().some((delivery) => delivery.source_key === key)) return;

      const binding = this.ports.authority.defaultBinding(turn.session_id);
      const connection = binding && this.repo.getConnection(binding.connection_id);

      if (!binding || !connection) return;
      this.reserveReply(key, {
        connection_id: connection.id,
        binding_id: binding.id,
        connection_epoch: connection.epoch,
        binding_epoch: binding.epoch,
        destination: destinationSnapshot(connection.provider, binding),
      });
    });
  }

  /**
   * Pins a delegated result to its source route before continuation dispatch.
   * @param key - Stable continuation source key.
   * @param sourceTurn - Turn whose original reply route must be retained.
   */
  reserveContinuation(key: string, sourceTurn: CompletedChannelTurn): void {
    this.repo.transaction(() => {
      if (this.repo.listDeliveries().some((delivery) => delivery.source_key === key)) return;

      const route = this.continuationRoute(sourceTurn);

      if (route) this.reserveReply(key, route, 'awaiting_continuation');
    });
  }

  private continuationRoute(turn: CompletedChannelTurn): ReplyRoute | undefined {
    if (turn.source_kind === 'channel') return this.channelRoute(turn);
    if (![...defaultReplyKinds, 'bot_result'].includes(turn.source_kind)) return;

    return this.repo.listDeliveries().find((delivery) => delivery.source_key === turnKey(turn));
  }

  private channelRoute(turn: CompletedChannelTurn): ReplyRoute | undefined {
    const event = this.repo.listEvents().find((item) => `channel:${item.id}` === turn.source_key);

    if (!event || (event.turn_id !== null && event.turn_id !== turn.id)) return;

    const binding = this.ports.authority.bindingFor(event);
    const connection = this.repo.getConnection(event.connection_id);

    if (!binding || !connection || binding.session_id !== turn.session_id) return;

    const route = {
      connection_id: event.connection_id,
      binding_id: event.binding_id,
      connection_epoch: event.connection_epoch,
      binding_epoch: event.binding_epoch,
      destination: destinationSnapshot(connection.provider, binding),
    };

    // Pin the active source reply first so its continuation cannot block it.
    if (['queued', 'dispatching', 'running', 'waiting'].includes(turn.status))
      this.reserveReply(`turn:${turn.id}`, route);

    return route;
  }

  private reserveReply(
    key: string,
    route: ReplyRoute,
    state: 'awaiting_result' | 'awaiting_continuation' = 'awaiting_result',
  ) {
    if (this.repo.listDeliveries().some((delivery) => delivery.source_key === key)) return;
    this.repo.insertDelivery({
      connection_id: route.connection_id,
      binding_id: route.binding_id,
      connection_epoch: route.connection_epoch,
      binding_epoch: route.binding_epoch,
      destination: route.destination,
      source_key: key,
      purpose: 'reply',
      state,
      operation: 'send',
      error: null,
      parts: [],
      current_part: 0,
    });
  }

  private cancelTurn(delivery: Delivery, error: string) {
    this.repo.updateDelivery(delivery.id, { state: 'cancelled', error });
  }

  private resultText(turn: ChannelTurn): string | null {
    const result = turn.result;

    if (result && typeof result !== 'string' && result.role && result.role !== 'assistant')
      return null;

    try {
      return channelResultText(result);
    } catch (error) {
      if (error instanceof ChannelError && error.code === 'unsupported_result') return null;
      throw error;
    }
  }

  private settleTurn(id: number, turn: ChannelTurn | null) {
    const delivery = this.repo.getDelivery(id);

    if (!delivery || !['awaiting_result', 'awaiting_continuation'].includes(delivery.state)) return;

    const connection = this.ports.authority.deliveryCurrent(delivery);

    if (!connection) return this.cancelTurn(delivery, 'stale_or_revoked_route');
    if (!turn) return this.cancelTurn(delivery, 'turn_missing');
    if (['failed', 'cancelled'].includes(turn.status))
      return this.cancelTurn(delivery, turn.status);
    if (turn.status !== 'completed') return this.awaitTurn(delivery);

    const text = this.resultText(turn);

    if (text === null) return this.cancelTurn(delivery, 'unsupported_result');
    this.fillTurn(delivery, connection, text);
  }

  private awaitTurn(delivery: Delivery) {
    if (delivery.state === 'awaiting_continuation')
      this.repo.updateDelivery(delivery.id, { state: 'awaiting_result' });
  }

  private fillTurn(delivery: Delivery, connection: Connection, text: string) {
    const binding = this.repo.getBinding(delivery.binding_id!)!;
    let payload: ReturnType<typeof buildDelivery>;

    try {
      payload = buildDelivery({ key: delivery.source_key, purpose: 'reply' }, connection, binding, [
        'send',
        { text },
      ]);
    } catch (error) {
      this.repo.updateDelivery(delivery.id, { state: 'rejected', error: 'reply_enqueue_failed' });
      throw error;
    }

    this.repo.updateDelivery(delivery.id, { state: 'pending', parts: payload.parts });
  }

  /**
   * Refreshes only existing reply reservations from durable session turns.
   * @returns Resolves after all waiting reservations have been checked.
   * @throws {ChannelError} If completed output cannot form a valid delivery.
   */
  async refreshTurns(): Promise<void> {
    for (const delivery of this.repo.listDeliveries(['awaiting_result', 'awaiting_continuation'])) {
      const sessions = this.ports.authority.ports.sessions;
      const continuation = delivery.source_key.startsWith('bot-result:');
      const turn = await (continuation
        ? sessions.turnBySource(delivery.source_key)
        : sessions.getTurn(delivery.source_key.slice('turn:'.length)));

      // A delegated child can still be running before its continuation exists.
      if (
        delivery.state === 'awaiting_continuation' &&
        !turn &&
        this.ports.authority.deliveryCurrent(delivery)
      )
        continue;
      this.settleTurn(delivery.id, turn);
    }
  }

  /**
   * Persists idempotent lifecycle reactions for an authorized message.
   * @param event - Source message with a provider message identity.
   * @param phase - Turn lifecycle phase to represent.
   * @returns Resolves after the required reaction deliveries are reserved.
   */
  async reaction(event: ChannelEvent, phase: 'start' | 'success' | 'failure'): Promise<void> {
    if (event.payload.kind !== 'message' || !event.payload.external_message_key) return;
    if (!(await this.ports.authority.eventCurrent(event))) return;

    const binding = this.ports.authority.bindingFor(event)!;
    const connection = this.repo.getConnection(event.connection_id)!;

    for (const operation of reactionOperations(connection.provider, phase)) {
      const key = `reaction:${event.id}:${phase}:${operation.operation}`;

      if (
        this.repo
          .listDeliveries()
          .some((delivery) => delivery.source_key === key && delivery.binding_id === binding.id)
      )
        continue;

      const route = event.payload.conversation_start ? { ...binding, thread_key: '' } : binding;

      this.repo.insertDelivery(
        buildDelivery({ key, purpose: 'lifecycle' }, connection, route, [
          operation.operation,
          { emoji: operation.emoji, external_message_key: event.payload.external_message_key },
        ]),
      );
    }
  }

  /**
   * Lists unique active destinations with currently usable credentials.
   * @returns Connected, credential-validated binding destinations.
   */
  async messageDestinations() {
    const connections = await Promise.all(
      this.repo.listConnections().map(async (connection) => {
        if (
          connection.state !== 'connected' ||
          !(await this.ports.authority.ports.connections.token(connection))
        )
          return [];

        return this.destinationsFor(connection);
      }),
    );
    const unique = new Map(
      connections.flat().map((destination) => [JSON.stringify(destination), destination]),
    );

    return [...unique.values()];
  }

  private destinationsFor(connection: Connection) {
    return this.repo
      .listBindings(connection.id)
      .filter((binding) => binding.state === 'active')
      .map((binding) => ({
        connection_id: connection.id,
        provider: connection.provider,
        label: connection.label,
        channel_key: binding.channel_key,
        guild_key: binding.guild_key,
        thread_key: binding.thread_key,
      }));
  }

  private existingMessage(key: string, digest: string): Delivery | undefined {
    const existing = this.repo
      .listDeliveries()
      .find((delivery) => delivery.source_key === key && delivery.binding_id === null);

    if (existing && existing.destination.request_hash !== digest)
      throw new ChannelError('idempotency_conflict');

    return existing;
  }

  /**
   * Persists an explicit message on an already authorized route.
   * @param caller - Identity that scopes idempotency and status access.
   * @param requestKey - Caller-scoped stable request identity.
   * @param destination - Connection and exact provider route.
   * @param text - Nonblank message, limited to 16000 UTF-8 bytes.
   * @returns Existing matching delivery or newly queued delivery.
   * @throws {ChannelError} If invalid, unauthorized or the request key conflicts.
   */
  async sendMessage(
    caller: string,
    requestKey: string,
    destination: Destination,
    text: string,
  ): Promise<Delivery> {
    validateMessage(destination, text, requestKey);

    const route = routeFrom(destination);
    const digest = createHash('sha256')
      .update(JSON.stringify([destination.connection_id, route, text]))
      .digest('hex')
      .toUpperCase();
    const key = `message:${caller}:${requestKey}`;
    const existing = this.existingMessage(key, digest);

    if (existing) return existing;

    const connection = this.repo.getConnection(destination.connection_id);

    if (!connection || !(await this.ports.authority.ports.connections.token(connection)))
      throw new ChannelError('forbidden_or_stale');
    if (!this.ports.authority.routeAllowed(connection, route))
      throw new ChannelError('forbidden_or_stale');

    return this.repo.transaction(
      () =>
        this.existingMessage(key, digest) ??
        this.repo.insertDelivery(
          buildDelivery(
            { key, purpose: 'explicit', request_hash: digest },
            connection,
            { ...route, id: null, epoch: null },
            ['send', { text }],
          ),
        ),
    );
  }

  /**
   * Retrieves an explicit delivery owned by a caller.
   * @param caller - Identity that originally submitted the message.
   * @param id - Delivery ID to inspect.
   * @returns Caller-owned explicit delivery.
   * @throws {ChannelError} If the delivery is missing or belongs to another caller.
   */
  messageStatus(caller: string, id: number): Delivery {
    const delivery = this.repo.getDelivery(id);

    if (
      !delivery ||
      delivery.purpose !== 'explicit' ||
      !delivery.source_key.startsWith(`message:${caller}:`)
    )
      throw new ChannelError('not_found');

    return delivery;
  }

  private status(binding: Binding, connection: Connection) {
    const destination = destinationSnapshot(connection.provider, binding);

    delete destination.physical_key;

    return {
      binding_id: binding.id,
      epoch: binding.epoch,
      state: binding.state,
      actions: ['status', 'send'],
      destination: { ...destination, connection_id: connection.id },
    };
  }

  /**
   * Reads route status or queues a send for the current session turn.
   * @param context - Caller session and runtime generation.
   * @param action - Status request or send parameters.
   * @returns Route status or queued delivery identity and state.
   * @throws {ChannelError} If unsupported, unbound, stale, forbidden or invalid.
   */
  async performAction(context: SessionContext, action: ChannelAction) {
    if (action.action !== 'status' && action.action !== 'send')
      throw new ChannelError('unsupported_action');

    const { binding, connection } = await this.ports.authority.actionBinding(context);

    if (action.action === 'status') return this.status(binding, connection);

    const send = action as {
      action: 'send';
      text: string;
      request_key?: string;
      destination?: string;
    };

    if (send.destination !== undefined && send.destination !== binding.channel_key)
      throw new ChannelError('forbidden_or_stale');

    const delivery = await this.enqueue(
      {
        key: `action:${context.session_id}:${send.request_key ?? randomUUID()}`,
        purpose: 'action',
        expected_binding_epoch: binding.epoch,
      },
      binding.id,
      send.text,
    );

    return { id: delivery.id, state: delivery.state };
  }

  /**
   * Reads the current session route or a delivery pinned to that route.
   * @param context - Caller session and runtime generation.
   * @param deliveryId - Optional delivery ID; omit for route status.
   * @returns Authorized route status or delivery state.
   * @throws {ChannelError} If session authority fails or the delivery is not on its current binding.
   */
  async channelStatus(context: SessionContext, deliveryId?: number) {
    if (deliveryId === undefined) return this.performAction(context, { action: 'status' });

    const { binding } = await this.ports.authority.actionBinding(context);
    const delivery = this.repo.getDelivery(deliveryId);

    if (!delivery || delivery.binding_id !== binding.id || delivery.binding_epoch !== binding.epoch)
      throw new ChannelError('delivery_not_found');

    return { id: delivery.id, state: delivery.state, binding_id: binding.id };
  }
}
