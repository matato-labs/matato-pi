import type { ChannelContext } from '../domain/sessions/index.js';

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | Array<JsonValue>
  | { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };

export type Provider = 'discord' | 'telegram';

export interface Connection {
  id: number;
  provider: Provider;
  label: string;
  secret_ref: string;
  bot_id: string | null;
  credential_fingerprint: string | null;
  enabled: boolean;
  mode: 'gateway' | 'polling';
  state: string;
  last_error: string | null;
  epoch: number;
  cursor: string | null;
  next_attempt_at: string | null;
  agent_id: number | null;
  allowed_sender_ids: Array<string>;
  allowed_destination_ids: Array<string>;
  config: JsonObject;
  inserted_at: string;
  updated_at: string;
}

export interface Binding {
  id: number;
  connection_id: number;
  channel_key: string;
  guild_key: string;
  thread_key: string;
  scope_key: string;
  session_id: string | null;
  state: string;
  epoch: number;
  inserted_at: string;
  updated_at: string;
}

export interface NormalizedEvent {
  event_key: string;
  kind: 'message' | 'interaction' | 'reaction' | 'edit' | 'delete';
  actor_key: string;
  actor_type?: ChannelContext['actorType'];
  audience?: ChannelContext['audience'];
  channel_key: string;
  guild_key?: string;
  thread_key?: string;
  external_message_key?: string;
  text: string;
  cursor?: string;
  conversation_start?: boolean;
  attachments?: Array<JsonObject>;
  [key: string]: JsonValue | undefined;
}

export interface PreparedInput {
  message: string;
  channelContext?: ChannelContext;
  images?: Array<{
    type: 'image';
    data: string;
    mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  }>;
}

export interface ChannelEvent {
  id: number;
  connection_id: number;
  binding_id: number | null;
  event_key: string;
  connection_epoch: number;
  binding_epoch: number | null;
  payload: NormalizedEvent;
  prepared_input: PreparedInput | null;
  media_artifacts: JsonObject;
  state: string;
  turn_id: string | null;
  admission_session_id: string | null;
  interaction_ack_state: string | null;
  error: string | null;
  inserted_at: string;
  updated_at: string;
}

export interface DeliveryAttempt {
  state: string;
  error: string | null;
  inserted_at: string | null;
  updated_at: string | null;
}

export interface DeliveryPart {
  position: number;
  text: string;
  payload: JsonObject;
  state: string;
  attempts: number;
  message_key: string | null;
  history: Array<DeliveryAttempt>;
  inserted_at: string | null;
  updated_at: string | null;
}

export interface Delivery {
  id: number;
  connection_id: number;
  binding_id: number | null;
  source_key: string;
  purpose: string;
  connection_epoch: number;
  binding_epoch: number | null;
  destination: JsonObject;
  state: string;
  operation: string;
  error: string | null;
  parts: Array<DeliveryPart>;
  current_part: number;
  inserted_at: string;
  updated_at: string;
}

export type NewRecord<T extends { id: number; inserted_at: string; updated_at: string }> = Omit<
  T,
  'id' | 'inserted_at' | 'updated_at'
>;

export interface ChannelsRepository {
  /**
   * Runs synchronous work atomically, rolling back if it throws.
   * @param operation - Work to execute within the transaction.
   * @returns Value returned by the operation.
   * @throws {Error} If the operation or transaction fails.
   */
  transaction<T>(operation: () => T): T;

  /**
   * Lists stored provider connections.
   * @returns Connection records.
   */
  listConnections(): Array<Connection>;

  /**
   * Loads a connection by identity.
   * @param id - Connection ID.
   * @returns Connection, or undefined if missing.
   */
  getConnection(id: number): Connection | undefined;

  /**
   * Inserts a connection with generated identity and timestamps.
   * @param value - Initial connection fields.
   * @returns Inserted connection.
   */
  insertConnection(value: NewRecord<Connection>): Connection;

  /**
   * Updates stored connection fields.
   * @param id - Connection ID.
   * @param value - Fields to replace.
   * @returns Updated connection.
   * @throws {Error} If the connection is missing or storage fails.
   */
  updateConnection(id: number, value: Partial<NewRecord<Connection>>): Connection;

  /**
   * Lists current and historical conversation bindings.
   * @param connectionId - Optional owner filter.
   * @returns Matching bindings.
   */
  listBindings(connectionId?: number): Array<Binding>;

  /**
   * Loads a conversation binding.
   * @param id - Binding ID.
   * @returns Binding, or undefined if missing.
   */
  getBinding(id: number): Binding | undefined;

  /**
   * Inserts a conversation route with generated identity and timestamps.
   * @param value - Initial binding fields.
   * @returns Inserted binding.
   */
  insertBinding(value: NewRecord<Binding>): Binding;

  /**
   * Updates a stored conversation binding.
   * @param id - Binding ID.
   * @param value - Fields to replace.
   * @returns Updated binding.
   * @throws {Error} If the binding is missing or storage fails.
   */
  updateBinding(id: number, value: Partial<NewRecord<Binding>>): Binding;

  /**
   * Lists durable incoming events.
   * @param states - Optional allowed-state filter.
   * @returns Matching events.
   */
  listEvents(states?: Array<string>): Array<ChannelEvent>;

  /**
   * Loads a durable incoming event.
   * @param id - Event ID.
   * @returns Event, or undefined if missing.
   */
  getEvent(id: number): ChannelEvent | undefined;

  /**
   * Inserts a normalized incoming event.
   * @param value - Initial event fields.
   * @returns Inserted event with identity and timestamps.
   */
  insertEvent(value: NewRecord<ChannelEvent>): ChannelEvent;

  /**
   * Updates durable ingress or admission state.
   * @param id - Event ID.
   * @param value - Fields to replace.
   * @returns Updated event.
   * @throws {Error} If the event is missing or storage fails.
   */
  updateEvent(id: number, value: Partial<NewRecord<ChannelEvent>>): ChannelEvent;

  /**
   * Lists durable outbound deliveries.
   * @param states - Optional allowed-state filter.
   * @returns Matching deliveries.
   */
  listDeliveries(states?: Array<string>): Array<Delivery>;

  /**
   * Loads an outbound delivery and its attempt history.
   * @param id - Delivery ID.
   * @returns Delivery, or undefined if missing.
   */
  getDelivery(id: number): Delivery | undefined;

  /**
   * Inserts an outbound delivery reservation.
   * @param value - Initial delivery fields and parts.
   * @returns Inserted delivery with identity and timestamps.
   */
  insertDelivery(value: NewRecord<Delivery>): Delivery;

  /**
   * Updates durable delivery state and parts.
   * @param id - Delivery ID.
   * @param value - Fields to replace.
   * @returns Updated delivery.
   * @throws {Error} If the delivery is missing or storage fails.
   */
  updateDelivery(id: number, value: Partial<NewRecord<Delivery>>): Delivery;
}

export interface SessionContext {
  session_id: string;
  agent_id: number | null;
  generation: string;
}

export type ChannelTurnResult =
  | string
  | {
      role?: string;
      text?: string;
      content?: string | Array<{ type: string; text?: string }>;
    }
  | null;

export interface ChannelTurn {
  id: string;
  status: string;
  started_at?: string | null;
  result?: ChannelTurnResult;
  error?: string | null;
}

export interface ChannelSourceTurn {
  id: string;
  source_kind: string;
  source_key: string;
}

export interface CompletedChannelTurn {
  id: string;
  session_id: string;
  source_kind: string;
  source_key?: string;
  status: string;
  result: ChannelTurnResult;
}

export interface ChannelSessions {
  /**
   * Reads the session's active source turn.
   * @param id - Session ID.
   * @returns Active turn identity, or null if idle.
   */
  activeTurn(id: string): Promise<ChannelSourceTurn | null>;

  /**
   * Resolves a bot's standing session without starting its runtime.
   * @param input - Required agent ID; the production adapter ignores other requested fields.
   * @returns Existing standing session ID; channel traffic shares the bot's history.
   * @throws {Error} If the bot or its standing session is unavailable.
   */
  create(input: {
    id: string;
    name: string;
    agent_id: number | null;
    source: 'channel';
  }): Promise<string>;

  /**
   * Opens the session runtime before turn submission.
   * @param id - Session ID.
   * @returns Resolves when the runtime is ready.
   * @throws {Error} If runtime startup fails.
   */
  open(id: string): Promise<void>;

  /**
   * Reads the current runtime identity for authorization.
   * @param id - Session ID.
   * @returns Runtime context, or null if no runtime exists.
   */
  peerContext(id: string): Promise<SessionContext | null>;

  /**
   * Submits prepared input with a durable channel source key.
   * @param id - Target session ID.
   * @param input - Text and optional inline images.
   * @param source - Stable source key used for admission reconciliation.
   * @returns Accepted durable turn.
   * @throws {Error} If turn submission fails; reconcile by source before retrying.
   */
  submitTurn(
    id: string,
    input: PreparedInput,
    source: { key: string; kind: 'channel' },
  ): Promise<ChannelTurn>;

  /**
   * Reads a durable session turn.
   * @param id - Turn ID.
   * @returns Turn, or null if missing.
   */
  getTurn(id: string): Promise<ChannelTurn | null>;

  /**
   * Finds a turn accepted for a stable source.
   * @param key - Source key recorded at admission.
   * @returns Matching turn, or null if none exists.
   */
  turnBySource(key: string): Promise<ChannelTurn | null>;

  /**
   * Stops a session runtime and its queued work while preserving history.
   * @param id - Session ID.
   * @returns Resolves when shutdown completes.
   * @throws {Error} If shutdown fails.
   */
  stop(id: string): Promise<void>;

  /**
   * Deletes an unattached session created during interrupted admission.
   * @param id - Orphan session ID.
   * @returns Resolves after deletion.
   * @throws {Error} If deletion fails and cleanup must be retried.
   */
  delete(id: string): Promise<void>;
}

export interface ChannelSecrets {
  /**
   * Checks whether secret storage is configured.
   * @returns Whether credentials can be persisted.
   */
  configured(): boolean;

  /**
   * Reads a credential without exposing it in channel records.
   * @param key - Secret reference.
   * @returns Stored credential, or null when unavailable.
   * @throws {Error} If secret storage cannot be read.
   */
  get(key: string): Promise<string | null>;

  /**
   * Persists an integration credential.
   * @param key - Secret reference.
   * @param value - Credential plaintext for the secret store only.
   * @returns Resolves after persistence.
   * @throws {Error} If secret storage cannot be written.
   */
  put(key: string, value: string): Promise<void>;
}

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

export interface ChannelMediaWorker {
  /**
   * Reserves and launches bounded attachment preparation if capacity permits.
   * @param id - Pending event ID.
   * @returns Resolves after the reservation attempt, not the download.
   */
  prepare(id: number): Promise<void>;

  /**
   * Aborts owned jobs and recovers interrupted media state.
   * @returns Resolves after recovery and cleanup.
   * @throws {Error} If persistence fails.
   */
  recover(): Promise<void>;

  /**
   * Waits for current media jobs.
   * @returns Resolves after jobs settle.
   * @throws {Error} If media persistence failed.
   */
  flush(): Promise<void>;

  /**
   * Fences new preparation and recovers interrupted jobs.
   * @returns Resolves after owned media work stops.
   * @throws {Error} If recovery fails.
   */
  stop(): Promise<void>;

  /**
   * Reclaims incomplete media without deleting retained conversation files.
   * @param id - Event ID to clean.
   * @returns Resolves after cleanup.
   */
  cleanup?(id: number): Promise<void>;
}

export interface ChannelsDependencies {
  repository: ChannelsRepository;
  sessions: ChannelSessions;
  secrets: ChannelSecrets;
  providers: Record<Provider, ChannelProvider>;

  /**
   * Creates an agent for a provider integration.
   * @param provider - Integration requiring a bot agent.
   * @returns Provisioned agent ID.
   */
  provisionBot?(provider: Provider): number;

  /**
   * Creates the optional media owner for this channel runtime.
   * @param ports - Repository and epoch-pinned credential lookup.
   * @returns Media lifecycle service.
   */
  createMedia?(ports: {
    repository: ChannelsRepository;
    /**
     * Reads credentials only for the requested connection snapshot.
     * @param connection - Pinned connection identity and generation.
     * @returns Matching credential, or null if stale or unavailable.
     */
    token(connection: Connection): Promise<string | null>;
  }): ChannelMediaWorker;
  /**
   * Supplies the channel worker clock.
   * @returns Current time.
   */
  now?: () => Date;

  /**
   * Reports a sanitized background worker failure.
   * @param error - Error containing a safe diagnostic code.
   */
  onError?(error: Error): void;
}

export interface Destination {
  connection_id: number;
  channel_key: string;
  guild_key?: string;
  thread_key?: string;
}

export class ChannelError extends Error {
  /**
   * Creates a channel-domain error without provider response bodies.
   * @param code - Stable diagnostic code exposed to callers.
   */
  constructor(public readonly code: string) {
    super(code);
    this.name = 'ChannelError';
  }
}
