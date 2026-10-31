import { ChannelError } from './types.js';

import { targetBinding } from './routing.js';

import type {
  ChannelEvent,
  ChannelProvider,
  ChannelsRepository,
  Connection,
  NormalizedEvent,
  Provider,
} from './types.js';

import { buildDelivery } from './outbox.js';

import type { ChannelAuthority } from './authority.js';

export class ChannelIngress {
  /**
   * Connects durable ingress to route authorization and provider adapters.
   * @param ports - Repository, authority, providers and binding retirement callback.
   */
  constructor(
    readonly ports: {
      repository: ChannelsRepository;
      authority: ChannelAuthority;
      providers: Record<Provider, ChannelProvider>;
      /**
       * Notifies the runtime after a binding is retired.
       * @param bindingId - Retired binding ID.
       */
      retired?(bindingId: number): void;
    },
  ) {}

  private get repo() {
    return this.ports.repository;
  }

  private allowed(connection: Connection, epoch: number, event: NormalizedEvent): boolean {
    if (!this.ports.authority.connectionCurrent(connection, epoch)) return false;
    if (!connection.allowed_sender_ids.includes(event.actor_key)) return false;

    return connection.provider !== 'discord' || event.actor_key !== connection.bot_id;
  }

  private async authorize(id: number, epoch: number, event: NormalizedEvent): Promise<Connection> {
    const connection = this.ports.authority.ports.connections.required(id);

    if (!this.allowed(connection, epoch, event)) throw new ChannelError('forbidden_or_stale');
    if (!(await this.ports.authority.ports.connections.token(connection)))
      throw new ChannelError('forbidden_or_stale');

    return connection;
  }

  /**
   * Authorizes, prepares and deduplicates an incoming provider event.
   * @param id - Owning connection ID.
   * @param epoch - Provider adapter's pinned connection generation.
   * @param incoming - Normalized event to validate and persist.
   * @returns Existing duplicate or newly stored event.
   * @throws {ChannelError} If the route is stale, forbidden or invalid.
   */
  async receiveEvent(id: number, epoch: number, incoming: NormalizedEvent): Promise<ChannelEvent> {
    const connection = await this.authorize(id, epoch, incoming);
    const event = await this.ports.authority.ports.connections.prepare(connection, incoming);

    await this.authorize(id, epoch, incoming);

    const target = connection.config.target_channel_id;

    if (typeof target === 'string' && event.channel_key !== target)
      throw new ChannelError('forbidden_or_stale');
    if (!event.event_key || !event.actor_key || !event.channel_key)
      throw new ChannelError('invalid_event');
    if (!['message', 'interaction', 'reaction', 'edit', 'delete'].includes(event.kind))
      throw new ChannelError('invalid_event');

    return this.repo.transaction(() => this.persist(connection, event));
  }

  private duplicate(connection: Connection, event: NormalizedEvent): ChannelEvent | undefined {
    const events = this.repo
      .listEvents()
      .filter((existing) => existing.connection_id === connection.id);
    const exact = events.find((existing) => existing.event_key === event.event_key);

    if (exact || connection.provider !== 'discord' || event.kind !== 'message') return exact;
    if (!event.external_message_key) return undefined;

    return events.find(
      (existing) =>
        existing.payload.kind === 'message' &&
        existing.payload.external_message_key === event.external_message_key,
    );
  }

  private persist(connection: Connection, event: NormalizedEvent): ChannelEvent {
    const duplicate = this.duplicate(connection, event);

    if (duplicate) return duplicate;

    const binding = this.resolveBinding(connection, event);
    const saved = this.repo.insertEvent({
      connection_id: connection.id,
      binding_id: binding.id,
      event_key: event.event_key,
      connection_epoch: connection.epoch,
      binding_epoch: binding.epoch,
      payload: event,
      prepared_input: null,
      media_artifacts: {},
      state: 'pending',
      turn_id: null,
      admission_session_id: null,
      interaction_ack_state: null,
      error: null,
    });

    if (event.conversation_start)
      this.repo.insertDelivery(
        buildDelivery(
          { key: `conversation:${saved.id}`, purpose: 'conversation' },
          connection,
          { ...binding, thread_key: '' },
          [
            'create_thread',
            {
              external_message_key: binding.thread_key,
              name: `Conversation ${binding.thread_key}`,
            },
          ],
        ),
      );
    if (event.cursor) this.repo.updateConnection(connection.id, { cursor: event.cursor });

    return saved;
  }

  private resolveBinding(connection: Connection, event: NormalizedEvent) {
    const target = targetBinding(this.repo, connection);

    if (target && !event.thread_key) return target;

    const shared = connection.provider === 'discord' && event.guild_key && event.thread_key;
    const route = {
      connection_id: connection.id,
      channel_key: event.channel_key,
      guild_key: event.guild_key ?? '',
      thread_key: event.thread_key ?? '',
      scope_key: shared ? 'thread' : event.actor_key,
    };
    const binding = this.repo
      .listBindings(connection.id)
      .find(
        (item) =>
          item.state === 'active' &&
          Object.entries(route).every(([key, value]) => item[key as keyof typeof route] === value),
      );

    return (
      binding ??
      this.repo.insertBinding({
        ...route,
        session_id: target?.session_id ?? null,
        state: 'active',
        epoch: 1,
      })
    );
  }

  /**
   * Retires a binding and creates its next generation without deleting history.
   * @param id - Active binding to replace.
   * @param expectedEpoch - Generation required for the reset.
   * @returns New active binding.
   * @throws {ChannelError} If the binding is missing or its generation changed.
   */
  resetBinding(id: number, expectedEpoch: number) {
    const replacement = this.repo.transaction(() => {
      const binding = this.repo.getBinding(id);

      if (!binding) throw new ChannelError('not_found');
      if (binding.state !== 'active' || binding.epoch !== expectedEpoch)
        throw new ChannelError('stale_epoch');
      this.repo.updateBinding(id, { state: 'retired' });

      return this.repo.insertBinding({
        connection_id: binding.connection_id,
        channel_key: binding.channel_key,
        guild_key: binding.guild_key,
        thread_key: binding.thread_key,
        scope_key: binding.scope_key,
        session_id:
          this.repo.getConnection(binding.connection_id)?.agent_id === null
            ? null
            : binding.session_id,
        state: 'active',
        epoch: binding.epoch + 1,
      });
    });

    this.ports.retired?.(id);

    return replacement;
  }

  /**
   * Attempts one durable Telegram interaction acknowledgment.
   * @param connection - Connection snapshot that received the interaction.
   * @param token - Transient interaction callback token, not the bot credential.
   * @param actor - Normalized interaction identity to match against storage.
   * @param answer - Response text, truncated to 200 code points.
   * @returns Resolves when the provider confirms the acknowledgment.
   * @throws {ChannelError} If unauthorized, already attempted, rejected or uncertain.
   */
  async answerInteraction(
    connection: Connection,
    token: string,
    actor: NormalizedEvent,
    answer: string,
  ): Promise<void> {
    const event = await this.reserveInteraction(connection, actor);
    const credential = await this.ports.authority.ports.connections.token(connection);

    if (!credential || this.repo.getEvent(event.id)?.interaction_ack_state !== null)
      throw new ChannelError('interaction_missing_or_already_attempted');
    this.repo.updateEvent(event.id, { interaction_ack_state: 'sending' });

    let state: 'answered' | 'rejected' | 'uncertain' = 'uncertain';

    try {
      state =
        (await this.ports.providers.telegram.answerInteraction?.(
          connection,
          credential,
          token,
          [...answer].slice(0, 200).join(''),
        )) ?? 'rejected';
    } catch {
      state = 'uncertain';
    }

    this.repo.updateEvent(event.id, { interaction_ack_state: state });
    if (state !== 'answered') throw new ChannelError(`interaction_${state}`);
  }

  private async reserveInteraction(
    connection: Connection,
    actor: NormalizedEvent,
  ): Promise<ChannelEvent> {
    const event = this.repo
      .listEvents()
      .find((item) => item.connection_id === connection.id && item.event_key === actor.event_key);

    if (connection.provider !== 'telegram' || !event || event.interaction_ack_state !== null)
      throw new ChannelError('forbidden_or_unsupported_interaction');
    if (
      event.connection_epoch !== connection.epoch ||
      !(await this.ports.authority.eventCurrent(event))
    )
      throw new ChannelError('forbidden_or_unsupported_interaction');
    if (!this.interactionMatches(event, actor))
      throw new ChannelError('forbidden_or_unsupported_interaction');

    return event;
  }

  private interactionMatches(event: ChannelEvent, actor: NormalizedEvent): boolean {
    return (
      event.payload.kind === 'interaction' &&
      event.payload.actor_key === actor.actor_key &&
      event.payload.channel_key === actor.channel_key
    );
  }
}
