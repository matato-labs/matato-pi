import { ChannelError } from '../types.js';

import type {
  ChannelProvider,
  Connection,
  NormalizedEvent,
  ProviderDeliveryRequest,
  ProviderSink,
} from '../types.js';

import { DiscordHttp, snowflake } from './http.js';

import type { DiscordFetch, DiscordResult } from './http.js';

import { DiscordThreads } from './threads.js';

import type { FindDiscordThread } from './threads.js';

import { DiscordGateway } from './gateway.js';

import type { DiscordGatewayOptions } from './gateway.js';

import { DiscordInteractions } from './interactions.js';

import { sendDiscord } from './outbound.js';

import type { ReadDiscordArtifact } from './outbound.js';

export interface DiscordProviderOptions extends DiscordGatewayOptions {
  fetch: DiscordFetch;
  findThread: FindDiscordThread;
  readArtifact?: ReadDiscordArtifact;
}

export class DiscordProvider implements ChannelProvider {
  private readonly http: DiscordHttp;
  private readonly threads: DiscordThreads;

  /**
   * Creates the Discord HTTP, thread and gateway adapter.
   * @param options - Transports, thread lookup and optional artifact reader and clock.
   */
  constructor(private readonly options: DiscordProviderOptions) {
    this.http = new DiscordHttp(options.fetch);
    this.threads = new DiscordThreads(this.http, options.findThread);
  }

  /**
   * Confirms the credential belongs to a Discord bot.
   * @param token - Bot credential to verify.
   * @returns Verified bot ID and username.
   * @throws {ChannelError} If verification fails or the identity is not a bot.
   */
  async verify(token: string): Promise<{ id: string; name: string }> {
    try {
      const response = await this.http.request(token, 'GET', '/users/@me');

      if (
        response.status === 200 &&
        response.body?.bot === true &&
        response.body.id &&
        snowflake(response.body.id)
      ) {
        return { id: response.body.id, name: response.body.username ?? response.body.id };
      }
    } catch {
      /* Never expose provider bodies, routes or credentials in diagnostics. */
    }

    throw new ChannelError('identity_verification_failed');
  }

  /**
   * Resolves a message to its existing or discoverable conversation thread.
   * @param connection - Connection snapshot and bot identity.
   * @param token - Current bot credential.
   * @param event - Normalized incoming event.
   * @returns Event with validated conversation routing.
   * @throws {ChannelError} If a mention is required or channel discovery fails.
   */
  prepare(connection: Connection, token: string, event: NormalizedEvent): Promise<NormalizedEvent> {
    return this.threads.prepare(connection, token, event);
  }

  /**
   * Starts the reconnecting gateway for one connection generation.
   * @param connection - Enabled verified connection snapshot.
   * @param token - Credential pinned to that snapshot.
   * @param sink - Ingress, cursor and failure callbacks.
   * @returns Async stop callback that waits for gateway shutdown.
   * @throws {ChannelError} If the connection is disabled.
   */
  async start(
    connection: Connection,
    token: string,
    sink: ProviderSink,
  ): Promise<() => Promise<void>> {
    if (!connection.enabled) throw new ChannelError('connection_disabled');

    return new DiscordGateway(
      this.options,
      new DiscordInteractions(this.http, this.options.now),
    ).start(connection, token, sink);
  }

  /**
   * Creates or reconciles the exact requested message thread.
   * @param request - Delivery, part, credential and cancellation signal.
   * @returns Verified thread receipt or sanitized failure outcome.
   */
  ensureConversation(request: ProviderDeliveryRequest): Promise<DiscordResult> {
    const { token, delivery, part, signal } = request;

    return this.threads.ensure(token, delivery.destination, part.payload, signal);
  }

  /**
   * Performs one Discord message, reaction or upload operation.
   * @param request - Pinned delivery part and cancellation signal.
   * @returns Receipt, rate limit, rejection or uncertain outcome.
   */
  send(request: ProviderDeliveryRequest): Promise<DiscordResult> {
    return sendDiscord(this.http, request, this.options.readArtifact);
  }
}

/**
 * Creates the Discord channel adapter with injected I/O.
 * @param options - HTTP, socket, route lookup and optional artifact services.
 * @returns Configured Discord provider.
 */
export function createDiscordProvider(options: DiscordProviderOptions): DiscordProvider {
  return new DiscordProvider(options);
}

export { normalizeDiscord } from './events.js';
export { discordIntents } from './gateway.js';
export type { DiscordFetch, DiscordResult } from './http.js';
export type { DiscordSocket } from './gateway.js';
