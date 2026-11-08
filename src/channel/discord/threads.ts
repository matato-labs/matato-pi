import { ChannelError } from '../types.ts';

import type { Binding } from '../types.ts';

import type { Connection } from '../connectionTypes.ts';

import type { JsonObject } from '../jsonTypes.ts';

import type { NormalizedEvent } from '../eventTypes.ts';

import { DiscordHttp, discordFailure, snowflake } from './http.ts';

import type { DiscordResponse, DiscordResult } from './http.ts';

/**
 * Finds a previously authorized provider thread binding.
 * @param connectionId - Owning connection ID.
 * @param guildKey - Provider guild identity.
 * @param threadKey - Provider thread identity.
 * @returns Parent channel and thread route, or undefined when no binding exists.
 */
export type FindDiscordThread = (
  connectionId: number,
  guildKey: string,
  threadKey: string,
) =>
  | Pick<Binding, 'channel_key' | 'thread_key'>
  | undefined
  | Promise<Pick<Binding, 'channel_key' | 'thread_key'> | undefined>;

type ChannelLookup =
  | { state: 'found'; channel: DiscordResponse }
  | { state: 'missing' }
  | Exclude<DiscordResult, { state: 'sent' }>;

interface Conversation {
  parent: string;
  guild: string;
  id: string;
  name: string;
}

function lookupError(lookup: Exclude<ChannelLookup, { state: 'found' }>): ChannelError {
  if (lookup.state === 'missing') return new ChannelError('channel_not_found');
  if (lookup.state === 'rateLimited') return new ChannelError('rate_limited');

  return new ChannelError(lookup.error);
}

function discoveredRoute(channel: DiscordResponse, event: NormalizedEvent): NormalizedEvent {
  if (channel.guild_id !== event.guild_key) throw new ChannelError('invalid_provider_channel');
  if (channel.type === 0) {
    if (!snowflake(event.external_message_key ?? ''))
      throw new ChannelError('missing_provider_identity');

    return { ...event, thread_key: event.external_message_key, conversation_start: true };
  }
  if (![10, 11, 12].includes(channel.type ?? -1) || !snowflake(channel.parent_id ?? ''))
    throw new ChannelError('unsupported_channel_type');

  return {
    ...event,
    channel_key: channel.parent_id!,
    thread_key: event.channel_key,
    conversation_start: false,
  };
}

function conversation(destination: JsonObject, payload: JsonObject): Conversation {
  const parent = (destination.channel_key as string) ?? '';
  const guild = (destination.guild_key as string) ?? '';

  if (!snowflake(parent) || !snowflake(guild)) throw new ChannelError('invalid_destination');
  if (destination.thread_key) throw new ChannelError('nested_thread');

  const id = (payload.external_message_key as string) ?? '';
  const name = (payload.name as string) ?? '';

  if (!snowflake(id) || !name || [...name].length > 100)
    throw new ChannelError('invalid_action_parameters');

  return { parent, guild, id, name };
}

function receipt(channel: DiscordResponse | null, request: Conversation): DiscordResult {
  return channel?.id === request.id &&
    channel.parent_id === request.parent &&
    channel.guild_id === request.guild &&
    channel.type === 11
    ? { state: 'sent', messageKey: request.id }
    : { state: 'uncertain', error: 'invalid_thread_receipt' };
}

export class DiscordThreads {
  /**
   * Creates provider thread routing and reconciliation services.
   * @param http - Bounded Discord API client.
   * @param findThread - Lookup for previously bound provider threads.
   */
  constructor(
    private readonly http: DiscordHttp,
    private readonly findThread: FindDiscordThread,
  ) {}

  /**
   * Looks up one exact channel identity without falling back to a parent.
   * @param token - Bot credential.
   * @param id - Discord channel identity.
   * @param signal - Optional lookup cancellation signal.
   * @returns Validated channel, missing state or sanitized failure.
   */
  async fetchChannel(token: string, id: string, signal?: AbortSignal): Promise<ChannelLookup> {
    if (!snowflake(id)) return { state: 'rejected', error: 'invalid_destination' };

    try {
      const response = await this.http.request(token, 'GET', `/channels/${id}`, { signal });

      if (response.status === 200 && response.body?.id === id)
        return { state: 'found', channel: response.body };
      if (response.status === 404) return { state: 'missing' };
      if (response.status === 200) return { state: 'uncertain', error: 'channel_lookup_failed' };

      return discordFailure(response);
    } catch {
      return { state: 'uncertain', error: 'transport_failure' };
    }
  }

  /**
   * Resolves guild messages to a stored thread or a validated mentioned channel.
   * @param connection - Bot connection snapshot.
   * @param token - Current bot credential.
   * @param event - Incoming normalized event.
   * @returns Original event or event with validated parent and thread routing.
   * @throws {ChannelError} If the mention or discovered channel is invalid or inaccessible.
   */
  async prepare(
    connection: Connection,
    token: string,
    event: NormalizedEvent,
  ): Promise<NormalizedEvent> {
    if (!event.guild_key || event.kind !== 'message') return event;

    const binding = await this.findThread(connection.id, event.guild_key, event.channel_key);

    if (binding)
      return {
        ...event,
        channel_key: binding.channel_key,
        thread_key: binding.thread_key,
        conversation_start: false,
      };

    const metadata = event.metadata as { mentions?: Array<string> } | undefined;

    if (!connection.bot_id || !metadata?.mentions?.includes(connection.bot_id))
      throw new ChannelError('mention_required');

    const lookup = await this.fetchChannel(token, event.channel_key);

    if (lookup.state !== 'found') throw lookupError(lookup);

    return discoveredRoute(lookup.channel, event);
  }

  /**
   * Reconciles or creates the exact public thread identified by its source message.
   * @param token - Bot credential.
   * @param destination - Parent channel and guild snapshot without a nested thread.
   * @param payload - Source message identity and thread name.
   * @param signal - Cancellation signal for lookup and creation.
   * @returns Verified exact thread receipt or safe failure outcome.
   */
  async ensure(
    token: string,
    destination: JsonObject,
    payload: JsonObject,
    signal: AbortSignal,
  ): Promise<DiscordResult> {
    let request: Conversation;

    try {
      request = conversation(destination, payload);
    } catch (error) {
      return {
        state: 'rejected',
        error: error instanceof ChannelError ? error.code : 'invalid_action_parameters',
      };
    }

    const existing = await this.fetchChannel(token, request.id, signal);

    if (existing.state === 'found') return receipt(existing.channel, request);
    if (existing.state !== 'missing') return existing;
    if (signal.aborted) return { state: 'uncertain', error: 'transport_failure' };

    return this.create(token, request, signal);
  }

  private async create(
    token: string,
    request: Conversation,
    signal: AbortSignal,
  ): Promise<DiscordResult> {
    try {
      const response = await this.http.request(
        token,
        'POST',
        `/channels/${request.parent}/messages/${request.id}/threads`,
        { body: { name: request.name, auto_archive_duration: 1440 }, signal },
      );

      if (response.status === 200 || response.status === 201)
        return receipt(response.body, request);
      if (response.status !== 400) return discordFailure(response);

      return this.reconcile(token, request, signal);
    } catch {
      return { state: 'uncertain', error: 'transport_failure' };
    }
  }

  private async reconcile(
    token: string,
    request: Conversation,
    signal: AbortSignal,
  ): Promise<DiscordResult> {
    // The message ID is the only safe reconciliation target; never send to its parent.
    const raced = await this.fetchChannel(token, request.id, signal);

    if (raced.state === 'found') return receipt(raced.channel, request);
    if (raced.state === 'missing') return { state: 'rejected', error: 'thread_creation_failed' };

    return raced;
  }
}
