import { ChannelError } from './types.ts';

import type { createConnections } from './connections.ts';

import type {
  Binding,
  ChannelSessions,
  ChannelSourceTurn,
  ChannelsRepository,
  SessionContext,
} from './types.ts';

import type { ChannelEvent } from './eventTypes.ts';

import type { Connection } from './connectionTypes.ts';

import type { Delivery } from './delivery/records.ts';

import type { Route } from './outbox.ts';

export type Connections = ReturnType<typeof createConnections>;

export class ChannelAuthority {
  /**
   * Connects route authorization to storage, sessions and credential checks.
   * @param ports - Domain services used to validate pinned routes.
   */
  constructor(
    readonly ports: {
      repository: ChannelsRepository;
      sessions: ChannelSessions;
      connections: Connections;
    },
  ) {}

  /**
   * Looks up the binding pinned to an event, including retired bindings.
   * @param event - Persisted channel event.
   * @returns Stored binding, or undefined when unbound or missing.
   */
  bindingFor(event: ChannelEvent): Binding | undefined {
    return event.binding_id === null
      ? undefined
      : this.ports.repository.getBinding(event.binding_id);
  }

  /**
   * Checks binding ownership, active state and generation.
   * @param connection - Expected owning connection.
   * @param binding - Binding snapshot to check.
   * @param epoch - Expected binding generation.
   * @returns Whether the binding matches the pinned route.
   */
  bindingCurrent(
    connection: Connection,
    binding: Binding | undefined,
    epoch: number | null,
  ): boolean {
    if (!binding || binding.connection_id !== connection.id) return false;

    return binding.state === 'active' && binding.epoch === epoch;
  }

  /**
   * Checks an event's connection credentials and binding generation.
   * @param event - Event with pinned route generations.
   * @returns Whether the event still has authority.
   */
  async eventCurrent(event: ChannelEvent): Promise<boolean> {
    const connection = this.ports.repository.getConnection(event.connection_id);

    if (!connection || connection.epoch !== event.connection_epoch) return false;
    if (!(await this.ports.connections.token(connection))) return false;

    return this.bindingCurrent(connection, this.bindingFor(event), event.binding_epoch);
  }

  /**
   * Checks whether a route matches an active binding.
   * @param connection - Connection whose bindings are searched.
   * @param route - Exact provider route to match.
   * @returns Whether an active binding authorizes the route.
   */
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

  /**
   * Checks connection availability and generation.
   * @param connection - Stored connection, if present.
   * @param epoch - Expected connection generation.
   * @returns Whether the connection is enabled, connected and current.
   */
  connectionCurrent(connection: Connection | undefined, epoch: number): connection is Connection {
    return (
      !!connection &&
      connection.enabled &&
      connection.state === 'connected' &&
      connection.epoch === epoch
    );
  }

  /**
   * Validates a delivery's pinned route without reading credentials.
   * @param delivery - Persisted delivery to authorize.
   * @returns Current owning connection, or null for a stale or revoked route.
   */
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

  /**
   * Validates a delivery before and after reading its pinned credential.
   * @param delivery - Persisted delivery to authorize.
   * @returns Authorized connection, or null when authority is unavailable.
   */
  async authorizeDelivery(delivery: Delivery): Promise<Connection | null> {
    const connection = this.deliveryCurrent(delivery);

    if (!connection || !(await this.ports.connections.token(connection))) return null;

    return this.deliveryCurrent(delivery);
  }

  /**
   * Resolves an action route for the current session and turn.
   * @param context - Caller session identity and runtime generation.
   * @returns Authorized binding and owning connection.
   * @throws {ChannelError} If the session is unbound or its authority changed.
   */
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

  /**
   * Finds the single connected default route assigned to a session.
   * @param sessionId - Session whose default route is requested.
   * @returns Unique route binding, or undefined if absent or ambiguous.
   */
  defaultBinding(sessionId: string): Binding | undefined {
    const bindings = this.ports.repository
      .listConnections()
      .filter((connection) => connection.enabled && connection.state === 'connected')
      .flatMap((connection) =>
        this.ports.repository
          .listBindings(connection.id)
          .filter((binding) => binding.state === 'active' && binding.scope_key !== 'target'),
      )
      .filter((binding) => binding?.session_id === sessionId);

    const routes = new Map(
      bindings.map((binding) => [
        JSON.stringify([
          binding.connection_id,
          binding.channel_key,
          binding.guild_key,
          binding.thread_key,
        ]),
        binding,
      ]),
    );

    return routes.size === 1 ? routes.values().next().value : undefined;
  }

  private async validateContext(context: SessionContext): Promise<void> {
    const peer = await this.ports.sessions.peerContext(context.session_id);

    if (!peer || !peer.generation) throw new ChannelError('forbidden_or_stale');
    if (peer.generation !== context.generation || peer.agent_id !== context.agent_id)
      throw new ChannelError('forbidden_or_stale');
  }
}
