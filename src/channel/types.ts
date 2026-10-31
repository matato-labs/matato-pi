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
  transaction<T>(operation: () => T): T;
  listConnections(): Array<Connection>;
  getConnection(id: number): Connection | undefined;
  insertConnection(value: NewRecord<Connection>): Connection;
  updateConnection(id: number, value: Partial<NewRecord<Connection>>): Connection;
  listBindings(connectionId?: number): Array<Binding>;
  getBinding(id: number): Binding | undefined;
  insertBinding(value: NewRecord<Binding>): Binding;
  updateBinding(id: number, value: Partial<NewRecord<Binding>>): Binding;
  listEvents(states?: Array<string>): Array<ChannelEvent>;
  getEvent(id: number): ChannelEvent | undefined;
  insertEvent(value: NewRecord<ChannelEvent>): ChannelEvent;
  updateEvent(id: number, value: Partial<NewRecord<ChannelEvent>>): ChannelEvent;
  listDeliveries(states?: Array<string>): Array<Delivery>;
  getDelivery(id: number): Delivery | undefined;
  insertDelivery(value: NewRecord<Delivery>): Delivery;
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
  activeTurn(id: string): Promise<ChannelSourceTurn | null>;
  create(input: {
    id: string;
    name: string;
    agent_id: number | null;
    source: 'channel';
  }): Promise<string>;
  open(id: string): Promise<void>;
  peerContext(id: string): Promise<SessionContext | null>;
  submitTurn(
    id: string,
    input: PreparedInput,
    source: { key: string; kind: 'channel' },
  ): Promise<ChannelTurn>;
  getTurn(id: string): Promise<ChannelTurn | null>;
  turnBySource(key: string): Promise<ChannelTurn | null>;
  stop(id: string): Promise<void>;
  delete(id: string): Promise<void>;
}
export interface ChannelSecrets {
  configured(): boolean;
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}
export interface ProviderSink {
  receive(event: NormalizedEvent): Promise<ChannelEvent>;
  updateCursor(cursor: string): void;
  current(): Promise<boolean>;
  failed?(code: string): void;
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
  verify(token: string): Promise<{ id: string; name?: string }>;
  start?(
    connection: Connection,
    token: string,
    sink: ProviderSink,
  ): Promise<() => void | Promise<void>>;
  prepare?(connection: Connection, token: string, event: NormalizedEvent): Promise<NormalizedEvent>;
  send?(request: ProviderDeliveryRequest): Promise<ProviderResult>;
  ensureConversation?(request: ProviderDeliveryRequest): Promise<ProviderResult>;
  answerInteraction?(
    connection: Connection,
    token: string,
    interactionToken: string,
    answer: string,
  ): Promise<'answered' | 'rejected' | 'uncertain'>;
}
export interface ChannelMediaWorker {
  prepare(id: number): Promise<void>;
  recover(): Promise<void>;
  flush(): Promise<void>;
  stop(): Promise<void>;
  cleanup?(id: number): Promise<void>;
}
export interface ChannelsDependencies {
  repository: ChannelsRepository;
  sessions: ChannelSessions;
  secrets: ChannelSecrets;
  providers: Record<Provider, ChannelProvider>;
  provisionBot?(provider: Provider): number;
  createMedia?(ports: {
    repository: ChannelsRepository;
    token(connection: Connection): Promise<string | null>;
  }): ChannelMediaWorker;
  now?: () => Date;
  onError?(error: Error): void;
}
export interface Destination {
  connection_id: number;
  channel_key: string;
  guild_key?: string;
  thread_key?: string;
}
export class ChannelError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = 'ChannelError';
  }
}
