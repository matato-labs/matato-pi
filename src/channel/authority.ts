import { ChannelError } from './types.js';
import type { createConnections } from './connections.js';
import type {
  Binding,
  ChannelEvent,
  ChannelSessions,
  ChannelsRepository,
  Connection,
  Delivery,
  SessionContext,
} from './types.js';
import type { Route } from './outbox.js';

export type Connections = ReturnType<typeof createConnections>;
export class ChannelAuthority {
  constructor(
    readonly ports: { repository: ChannelsRepository; sessions: ChannelSessions; connections: Connections },
  ) {}
  bindingFor(event: ChannelEvent): Binding | undefined {
    return event.binding_id === null ? undefined : this.ports.repository.getBinding(event.binding_id);
  }
  bindingCurrent(connection: Connection, binding: Binding | undefined, epoch: number | null): boolean {
    if (!binding || binding.connection_id !== connection.id) return false;
    return binding.state === 'active' && binding.epoch === epoch;
  }
  async eventCurrent(event: ChannelEvent): Promise<boolean> {
    const connection = this.ports.repository.getConnection(event.connection_id);
    if (!connection || connection.epoch !== event.connection_epoch) return false;
    if (!(await this.ports.connections.token(connection))) return false;
    return this.bindingCurrent(connection, this.bindingFor(event), event.binding_epoch);
  }
  routeAllowed(connection: Connection, route: Route): boolean {
    return this.ports.repository.listBindings(connection.id).some((binding) => this.routeMatches(binding, route));
  }
  private routeMatches(binding: Binding, route: Route): boolean {
    return (
      binding.state === 'active' &&
      binding.channel_key === route.channel_key &&
      binding.guild_key === route.guild_key &&
      binding.thread_key === route.thread_key
    );
  }
  connectionCurrent(connection: Connection | undefined, epoch: number): connection is Connection {
    return !!connection && connection.enabled && connection.state === 'connected' && connection.epoch === epoch;
  }
  deliveryCurrent(delivery: Delivery): Connection | null {
    const connection = this.ports.repository.getConnection(delivery.connection_id);
    if (!this.connectionCurrent(connection, delivery.connection_epoch)) return null;
    if (delivery.binding_id !== null) {
      const binding = this.ports.repository.getBinding(delivery.binding_id);
      return this.bindingCurrent(connection, binding, delivery.binding_epoch) ? connection : null;
    }
    return delivery.purpose === 'explicit' && this.routeAllowed(connection, delivery.destination as Route)
      ? connection
      : null;
  }
  async authorizeDelivery(delivery: Delivery): Promise<Connection | null> {
    const connection = this.deliveryCurrent(delivery);
    if (!connection || !(await this.ports.connections.token(connection))) return null;
    return this.deliveryCurrent(delivery);
  }
  async actionBinding(context: SessionContext): Promise<{ binding: Binding; connection: Connection }> {
    await this.validateContext(context);
    const binding = this.ports.repository.listBindings().find((item) => item.session_id === context.session_id);
    if (!binding) throw new ChannelError('unbound_session');
    const connection = this.ports.repository.getConnection(binding.connection_id);
    if (!connection || connection.agent_id !== context.agent_id) throw new ChannelError('forbidden_or_stale');
    if (!(await this.ports.connections.token(connection))) throw new ChannelError('forbidden_or_stale');
    if (!this.bindingCurrent(connection, this.ports.repository.getBinding(binding.id), binding.epoch))
      throw new ChannelError('forbidden_or_stale');
    await this.validateContext(context);
    return { binding, connection };
  }
  private async validateContext(context: SessionContext): Promise<void> {
    const peer = await this.ports.sessions.peerContext(context.session_id);
    if (!peer || !peer.generation) throw new ChannelError('forbidden_or_stale');
    if (peer.generation !== context.generation || peer.agent_id !== context.agent_id)
      throw new ChannelError('forbidden_or_stale');
  }
}
