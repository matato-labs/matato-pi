import { ChannelError } from './types.js';
import { targetBinding } from './routing.js';
import type { createConnections } from './connections.js';
import type {
  Binding,
  ChannelEvent,
  ChannelSessions,
  ChannelSourceTurn,
  ChannelsRepository,
  Connection,
  Delivery,
  SessionContext,
} from './types.js';
import type { Route } from './outbox.js';

export type Connections = ReturnType<typeof createConnections>;
export class ChannelAuthority {
  constructor(
    readonly ports: {
      repository: ChannelsRepository;
      sessions: ChannelSessions;
      connections: Connections;
    },
  ) {}
  bindingFor(event: ChannelEvent): Binding | undefined {
    return event.binding_id === null
      ? undefined
      : this.ports.repository.getBinding(event.binding_id);
  }
  bindingCurrent(
    connection: Connection,
    binding: Binding | undefined,
    epoch: number | null,
  ): boolean {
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
    return this.ports.repository
      .listBindings(connection.id)
      .some((binding) => this.routeMatches(binding, route));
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
    return (
      !!connection &&
      connection.enabled &&
      connection.state === 'connected' &&
      connection.epoch === epoch
    );
  }
  deliveryCurrent(delivery: Delivery): Connection | null {
    const connection = this.ports.repository.getConnection(delivery.connection_id);
    if (!this.connectionCurrent(connection, delivery.connection_epoch)) return null;
    if (delivery.binding_id !== null) {
      const binding = this.ports.repository.getBinding(delivery.binding_id);
      return this.bindingCurrent(connection, binding, delivery.binding_epoch) ? connection : null;
    }
    return delivery.purpose === 'explicit' &&
      this.routeAllowed(connection, delivery.destination as Route)
      ? connection
      : null;
  }
  async authorizeDelivery(delivery: Delivery): Promise<Connection | null> {
    const connection = this.deliveryCurrent(delivery);
    if (!connection || !(await this.ports.connections.token(connection))) return null;
    return this.deliveryCurrent(delivery);
  }
  async actionBinding(
    context: SessionContext,
  ): Promise<{ binding: Binding; connection: Connection }> {
    await this.validateContext(context);
    const turn = await this.ports.sessions.activeTurn(context.session_id);
    const binding = this.turnBinding(context.session_id, turn);
    const connection = this.ports.repository.getConnection(binding.connection_id);
    if (!connection || connection.agent_id !== context.agent_id)
      throw new ChannelError('forbidden_or_stale');
    if (!(await this.ports.connections.token(connection)))
      throw new ChannelError('forbidden_or_stale');
    if (
      !this.bindingCurrent(connection, this.ports.repository.getBinding(binding.id), binding.epoch)
    )
      throw new ChannelError('forbidden_or_stale');
    await this.validateContext(context);
    const currentTurn = await this.ports.sessions.activeTurn(context.session_id);
    if (currentTurn?.id !== turn?.id) throw new ChannelError('forbidden_or_stale');
    return { binding, connection };
  }
  private turnBinding(sessionId: string, turn: ChannelSourceTurn | null): Binding {
    const channel = turn?.source_kind === 'channel';
    const binding = channel
      ? this.sourceBinding(turn.id, turn.source_key)
      : this.defaultBinding(sessionId);
    if (!binding) throw new ChannelError(channel ? 'forbidden_or_stale' : 'unbound_session');
    if (binding.session_id !== sessionId) throw new ChannelError('forbidden_or_stale');
    return binding;
  }
  private sourceBinding(turnId: string, sourceKey: string): Binding | undefined {
    const event = this.ports.repository
      .listEvents()
      .find((item) => `channel:${item.id}` === sourceKey);
    if (!event || (event.turn_id !== null && event.turn_id !== turnId)) return;
    const connection = this.ports.repository.getConnection(event.connection_id);
    if (!this.connectionCurrent(connection, event.connection_epoch)) return;
    const binding = this.bindingFor(event);
    return this.bindingCurrent(connection, binding, event.binding_epoch) ? binding : undefined;
  }
  defaultBinding(sessionId: string): Binding | undefined {
    const bindings = this.ports.repository
      .listConnections()
      .filter((connection) => connection.enabled && connection.state === 'connected')
      .map((connection) => targetBinding(this.ports.repository, connection))
      .filter((binding) => binding?.session_id === sessionId);
    return bindings.length === 1 ? bindings[0] : undefined;
  }
  private async validateContext(context: SessionContext): Promise<void> {
    const peer = await this.ports.sessions.peerContext(context.session_id);
    if (!peer || !peer.generation) throw new ChannelError('forbidden_or_stale');
    if (peer.generation !== context.generation || peer.agent_id !== context.agent_id)
      throw new ChannelError('forbidden_or_stale');
  }
}
