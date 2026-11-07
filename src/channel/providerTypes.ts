import type { Connection } from './connectionTypes.ts';

import type { ChannelEvent, NormalizedEvent } from './eventTypes.ts';

import type { Delivery, DeliveryPart } from './delivery/records.ts';

export interface ProviderSink {
  /**
   * Authorizes and persists a normalized provider event.
   * @param event - Incoming event without transient credentials.
   * @returns Persisted or deduplicated event.
   * @throws {ChannelError} If the event is invalid or unauthorized.
   */
  receive(event: NormalizedEvent): Promise<ChannelEvent>;

  /**
   * Persists the provider cursor after event handling.
   * @param cursor - Next polling offset or gateway resume state.
   */
  updateCursor(cursor: string): void;

  /**
   * Rechecks pinned provider credentials and connection generation.
   * @returns Whether the adapter still owns current authority.
   */
  current(): Promise<boolean>;

  /**
   * Reports a terminal provider adapter failure.
   * @param code - Sanitized failure code without credentials.
   */
  failed?(code: string): void;

  /**
   * Acknowledges a persisted interaction once.
   * @param token - Transient provider interaction token.
   * @param event - Normalized interaction identity.
   * @param answer - Plain response text.
   * @returns Resolves on confirmed acknowledgment.
   * @throws {ChannelError} If unauthorized, already attempted or unconfirmed.
   */
  answerInteraction?(token: string, event: NormalizedEvent, answer: string): Promise<void>;
}

export type ProviderResult =
  | { state: 'sent'; messageKey: string }
  | { state: 'rateLimited'; retryAfterMs: number }
  | { state: 'rejected' | 'uncertain'; error: string };

export interface ProviderDeliveryRequest {
  connection: Connection;
  token: string;
  delivery: Delivery;
  part: DeliveryPart;
  signal: AbortSignal;
}

export interface ChannelProvider {
  /**
   * Verifies bot credentials against the provider.
   * @param token - Bot credential to verify.
   * @returns Verified bot identity and optional display name.
   * @throws {ChannelError} If identity verification fails.
   */
  verify(token: string): Promise<{ id: string; name?: string }>;

  /**
   * Starts receiving events for a pinned connection generation.
   * @param connection - Verified connected snapshot.
   * @param token - Credential matching the snapshot.
   * @param sink - Durable ingress and lifecycle callbacks.
   * @returns Stop callback that confirms adapter shutdown.
   * @throws {Error} If adapter startup fails.
   */
  start?(
    connection: Connection,
    token: string,
    sink: ProviderSink,
  ): Promise<() => void | Promise<void>>;

  /**
   * Resolves provider-specific conversation routing before persistence.
   * @param connection - Verified connection snapshot.
   * @param token - Current pinned bot credential.
   * @param event - Incoming normalized event.
   * @returns Event with validated routing information.
   * @throws {ChannelError} If route discovery or validation fails.
   */
  prepare?(connection: Connection, token: string, event: NormalizedEvent): Promise<NormalizedEvent>;

  /**
   * Performs one outbound request without internal retries.
   * @param request - Pinned delivery, part, credential and cancellation signal.
   * @returns Provider receipt, rate limit, rejection or uncertain outcome.
   */
  send?(request: ProviderDeliveryRequest): Promise<ProviderResult>;

  /**
   * Creates or reconciles the exact requested provider conversation.
   * @param request - Pinned thread request and cancellation signal.
   * @returns Verified conversation receipt or safe failure outcome.
   */
  ensureConversation?(request: ProviderDeliveryRequest): Promise<ProviderResult>;

  /**
   * Sends one provider interaction acknowledgment.
   * @param connection - Owning connection snapshot.
   * @param token - Bot credential.
   * @param interactionToken - Transient interaction callback identity.
   * @param answer - Plain response text.
   * @returns Confirmed, rejected or uncertain acknowledgment state.
   */
  answerInteraction?(
    connection: Connection,
    token: string,
    interactionToken: string,
    answer: string,
  ): Promise<'answered' | 'rejected' | 'uncertain'>;
}
