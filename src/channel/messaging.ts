import { createHash, randomUUID } from 'node:crypto';
import { ChannelError } from './types.js';
import type {
  Binding,
  ChannelEvent,
  ChannelsRepository,
  Connection,
  Delivery,
  Destination,
  Provider,
  SessionContext,
} from './types.js';
import { buildDelivery, destinationSnapshot } from './outbox.js';
import type { DeliverySource, Route } from './outbox.js';
import type { ChannelAuthority } from './authority.js';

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
  if (!destination.channel_key || !Object.values(routeFrom(destination)).every((value) => validBytes(value, 200)))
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
  constructor(readonly ports: { repository: ChannelsRepository; authority: ChannelAuthority }) {}
  private get repo() {
    return this.ports.repository;
  }
  async enqueue(source: DeliverySource, bindingId: number, text: string): Promise<Delivery> {
    const binding = this.repo.getBinding(bindingId);
    const connection = binding && this.repo.getConnection(binding.connection_id);
    if (!connection || !binding || binding.state !== 'active') throw new ChannelError('inactive_binding');
    if (!(await this.ports.authority.ports.connections.token(connection))) throw new ChannelError('inactive_binding');
    this.assertBinding(source, connection, binding);
    return this.repo.transaction(
      () =>
        this.repo
          .listDeliveries()
          .find((delivery) => delivery.source_key === source.key && delivery.binding_id === bindingId) ??
        this.repo.insertDelivery(buildDelivery(source, connection, binding, ['send', { text }])),
    );
  }
  private assertBinding(source: DeliverySource, connection: Connection, binding: Binding) {
    if (source.expected_binding_epoch !== undefined && source.expected_binding_epoch !== binding.epoch)
      throw new ChannelError('stale_binding_epoch');
    if (!this.ports.authority.bindingCurrent(connection, this.repo.getBinding(binding.id), binding.epoch))
      throw new ChannelError('inactive_binding');
  }
  async reaction(event: ChannelEvent, phase: 'start' | 'success' | 'failure'): Promise<void> {
    if (event.payload.kind !== 'message' || !event.payload.external_message_key) return;
    if (!(await this.ports.authority.eventCurrent(event))) return;
    const binding = this.ports.authority.bindingFor(event)!;
    const connection = this.repo.getConnection(event.connection_id)!;
    for (const operation of reactionOperations(connection.provider, phase)) {
      const key = `reaction:${event.id}:${phase}:${operation.operation}`;
      if (
        this.repo.listDeliveries().some((delivery) => delivery.source_key === key && delivery.binding_id === binding.id)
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
  async messageDestinations() {
    const connections = await Promise.all(
      this.repo.listConnections().map(async (connection) => {
        if (connection.state !== 'connected' || !(await this.ports.authority.ports.connections.token(connection)))
          return [];
        return this.destinationsFor(connection);
      }),
    );
    const unique = new Map(connections.flat().map((destination) => [JSON.stringify(destination), destination]));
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
    if (existing && existing.destination.request_hash !== digest) throw new ChannelError('idempotency_conflict');
    return existing;
  }
  async sendMessage(caller: string, requestKey: string, destination: Destination, text: string): Promise<Delivery> {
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
    if (!this.ports.authority.routeAllowed(connection, route)) throw new ChannelError('forbidden_or_stale');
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
  messageStatus(caller: string, id: number): Delivery {
    const delivery = this.repo.getDelivery(id);
    if (!delivery || delivery.purpose !== 'explicit' || !delivery.source_key.startsWith(`message:${caller}:`))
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
  async performAction(context: SessionContext, action: ChannelAction) {
    if (action.action !== 'status' && action.action !== 'send') throw new ChannelError('unsupported_action');
    const { binding, connection } = await this.ports.authority.actionBinding(context);
    if (action.action === 'status') return this.status(binding, connection);
    const send = action as { action: 'send'; text: string; request_key?: string; destination?: string };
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
  async channelStatus(context: SessionContext, deliveryId?: number) {
    if (deliveryId === undefined) return this.performAction(context, { action: 'status' });
    const { binding } = await this.ports.authority.actionBinding(context);
    const delivery = this.repo.getDelivery(deliveryId);
    if (!delivery || delivery.binding_id !== binding.id || delivery.binding_epoch !== binding.epoch)
      throw new ChannelError('delivery_not_found');
    return { id: delivery.id, state: delivery.state, binding_id: binding.id };
  }
}
