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
  constructor(private readonly options: DiscordProviderOptions) {
    this.http = new DiscordHttp(options.fetch);
    this.threads = new DiscordThreads(this.http, options.findThread);
  }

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

  prepare(connection: Connection, token: string, event: NormalizedEvent): Promise<NormalizedEvent> {
    return this.threads.prepare(connection, token, event);
  }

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

  ensureConversation({
    token,
    delivery,
    part,
    signal,
  }: ProviderDeliveryRequest): Promise<DiscordResult> {
    return this.threads.ensure(token, delivery.destination, part.payload, signal);
  }

  send(request: ProviderDeliveryRequest): Promise<DiscordResult> {
    return sendDiscord(this.http, request, this.options.readArtifact);
  }
}

export function createDiscordProvider(options: DiscordProviderOptions): DiscordProvider {
  return new DiscordProvider(options);
}
export { normalizeDiscord } from './events.js';
export { discordIntents } from './gateway.js';
export type { DiscordFetch, DiscordResult } from './http.js';
export type { DiscordSocket } from './gateway.js';
