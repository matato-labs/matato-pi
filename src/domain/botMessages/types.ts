import type { Message, TurnInput } from '../sessions/index.ts';

export type Awaitable<T> = T | Promise<T>;

export type MessageStatus = 'queued' | 'running' | 'waiting' | 'completed' | 'failed';

export type DeliveryStatus = 'pending' | 'sending' | 'consumed' | 'uncertain' | 'disabled';

export type ThreadMode = 'standing' | 'new';

export interface BotMessage {
  id: string;
  parentId: string | null;
  sourceSessionId: string;
  recipientId: number;
  sessionId: string | null;
  generation: string;
  message: string;
  threadMode: ThreadMode;
  status: MessageStatus;
  result: string | null;
  started: boolean;
  deliveryStatus: DeliveryStatus;
  insertedAt: string;
  updatedAt: string;
}

export interface MessageQuery {
  parentId?: string | null;
  sourceSessionId?: string;
  recipientId?: number;
  sessionId?: string;
  generation?: string;
  threadMode?: ThreadMode;
  statuses?: Array<MessageStatus>;
  deliveryStatuses?: Array<DeliveryStatus>;
  childrenOnly?: boolean;
}

export type MessageChanges = Partial<
  Pick<BotMessage, 'sessionId' | 'status' | 'result' | 'started' | 'deliveryStatus' | 'updatedAt'>
>;

export interface BotMessagesRepository {
  /**
   * Find a stored message.
   * @param id - The message ID.
   * @returns The message, or null when absent.
   */
  get(id: string): BotMessage | null;

  /**
   * List messages matching the supplied filters.
   * @param query - The optional execution, delivery, and ownership filters.
   * @returns The matching messages.
   */
  list(query?: MessageQuery): Array<BotMessage>;

  /**
   * Persist a new message.
   * @param message - The complete message record.
   * @returns The inserted message.
   */
  insert(message: BotMessage): BotMessage;

  /**
   * Persist changes to an existing message.
   * @param id - The message ID.
   * @param changes - The fields to change.
   * @returns The updated message.
   */
  update(id: string, changes: MessageChanges): BotMessage;

  /**
   * Run synchronous admission or delivery changes atomically.
   * @param operation - The work to commit together.
   * @returns The operation result.
   * @throws The operation error; all changes must roll back.
   */
  transaction<T>(operation: () => T): T;
}

export interface BotProfile {
  id: number;
  name: string;
  role: string | null;
  model: string | null;
  archivedAt: string | null;
}

export interface BotAgentsPort {
  /**
   * Find a messaging bot profile.
   * @param id - The agent ID.
   * @returns The profile, or null when absent, directly or asynchronously.
   */
  get(id: number): Awaitable<BotProfile | null>;

  /**
   * List messaging bot profiles.
   * @returns The bot profiles, directly or asynchronously.
   */
  list(): Awaitable<Array<BotProfile>>;
}

export interface BotSession {
  id: string;
  name: string | null;
  agentId: number | null;
  status: string;
}

export interface BotPeerContext {
  agentId: number | null;
  generation: string;
  status: string;
}

export type AssistantReply = Message;

export interface BotTurn {
  id: string;
  sessionId: string;
  sourceKey: string;
  sourceKind: string;
  input: TurnInput;
  status:
    | 'queued'
    | 'dispatching'
    | 'running'
    | 'waiting'
    | 'completed'
    | 'failed'
    | 'cancelled'
    | 'uncertain';
  result: AssistantReply | null;
  error: string | null;
  response: { success?: boolean; data?: { disposition?: string } | null } | null;
  insertedAt: string;
  updatedAt: string;
}

export type SubmitResult = { turn: BotTurn } | { disposition: 'handled' };

export interface BotSessionsPort {
  /**
   * Find session metadata for ownership checks.
   * @param id - The session ID.
   * @returns The session, or null when absent, directly or asynchronously.
   */
  get(id: string): Awaitable<BotSession | null>;

  /**
   * List sessions used to check recipient activity.
   * @returns The sessions, directly or asynchronously.
   */
  list(): Awaitable<Array<BotSession>>;
  // Nonarchived agent sessions, pinned/activity ordering, default limit 50.

  /**
   * List nonarchived agent sessions in pinned/activity order, with default limit 50.
   * @param agentId - The owning agent ID.
   * @returns The matching sessions, directly or asynchronously.
   */
  listForAgent(agentId: number): Awaitable<Array<BotSession>>;

  /**
   * Resolve the destination session owned by an agent.
   * @param agentId - The recipient agent ID.
   * @returns The destination session ID, directly or asynchronously.
   */
  createForAgent(agentId: number): Awaitable<string>;

  /**
   * Open a runtime for a persisted session.
   * @param id - The session ID.
   * @throws An error if the runtime cannot be opened.
   */
  open(id: string): Awaitable<void>;

  /**
   * Read runtime generation, ownership, and status.
   * @param id - The session ID.
   * @returns The active peer context, or null, directly or asynchronously.
   */
  peerContext(id: string): Awaitable<BotPeerContext | null>;
  // The admitted turn, never a queued turn; uncertain ownership must remain visible.

  /**
   * Read the admitted turn, never a queued turn, retaining uncertain ownership.
   * @param id - The session ID.
   * @returns The admitted turn, or null, directly or asynchronously.
   */
  activeTurn(id: string): Awaitable<BotTurn | null>;
  // Must durably deduplicate the key and reject mismatched session, input or kind.

  /**
   * Durably deduplicate a source key and submit its prompt.
   * @param sessionId - The destination session ID.
   * @param input - The prompt content.
   * @param source - The stable deduplication key and message kind.
   * @returns The admitted turn or handled disposition, directly or asynchronously.
   * @throws An error if the key conflicts with session, input, or kind; rejection must be definite to permit retry.
   */
  submitTurn(
    sessionId: string,
    input: { message: string },
    source: {
      key: string;
      kind: 'bot_message' | 'bot_result';
    },
  ): Awaitable<SubmitResult>;

  /**
   * Find a durable turn by its deduplication key.
   * @param key - The source key.
   * @returns The matching turn, or null, directly or asynchronously.
   */
  turnBySource(key: string): Awaitable<BotTurn | null>;
  // Only failed turns with response.success === false may be reset to queued.

  /**
   * Reset only a failed turn with response.success === false to queued.
   * @param id - The explicitly rejected turn ID.
   * @throws An error if the turn is not eligible for safe retry.
   */
  retryRejectedTurn(id: string): Awaitable<void>;
}

export type BotSessionEvent =
  | { type: 'agent_start' }
  | { type: 'agent_settled' }
  | { type: 'message_end'; message: AssistantReply }
  | { type: 'activity' };

export interface BotMessagesDependencies {
  repository: BotMessagesRepository;
  agents: BotAgentsPort;
  sessions: BotSessionsPort;
  // New reply-enabled children only; synchronous inside enqueue's transaction. Throw to roll back admission.

  /**
   * Record new reply-enabled child admission synchronously inside the enqueue transaction.
   * @param message - The newly inserted child message.
   * @param sourceTurn - The durable source turn that admitted the child.
   * @throws An error to roll back admission.
   */
  onMessageQueued?: (message: BotMessage, sourceTurn: BotTurn) => void;

  /**
   * Supply the clock used for progress and expiry.
   * @returns The current date.
   */
  now?: () => Date;

  /**
   * Allocate a durable message identifier.
   * @returns The new message ID.
   */
  newId?: () => string;

  /**
   * Report a periodic worker failure.
   * @param error - The worker error.
   */
  onWorkerError?: (error: Error) => void;
}

export interface SendMessageParams {
  bot_ids: Array<string>;
  message: string;
  reason?: string;
  rework?: boolean;
  thread?: ThreadMode;
  in_my_folder?: boolean;
  reply?: 'resume' | 'none';
  consult?: boolean;
  done_when?: string;
}

export interface MessageStatusParams {
  id?: string;
  wait_ms?: number | string;
}

export interface MessageReceipt {
  messageId: string;
  outcome: MessageStatus;
  threadId: string | null;
  botId: string;
  parentId: string | null;
  result: string | null;
}

export interface BotListing {
  id: string;
  name: string;
  role: string | null;
  model: string | null;
  team: null;
  status: 'busy' | 'idle';
}

export interface ThreadListing {
  id: string;
  name: string | null;
  agent_id: number | null;
  status: string;
  messages: Array<MessageReceipt>;
}

export interface BotMessages {
  /** Serialize deletion with admission, dispatch, and result delivery. */
  exclusive(operation: () => Promise<void>): Promise<void>;

  /**
   * List available peer bots and their activity.
   * @param sourceSessionId - The active source session ID.
   * @returns The active bot roster excluding the caller.
   * @throws BotMessagingError if the source context is invalid.
   */
  listBots(sourceSessionId: string): Promise<{ bots: Array<BotListing> }>;

  /**
   * Validate and atomically admit messages to distinct peer bots.
   * @param sourceSessionId - The active source session ID.
   * @param params - The targets, content, and supported send options.
   * @returns The admitted message receipts.
   * @throws BotMessagingError for invalid options, ownership, recipients, or message-tree limits.
   */
  sendMessage(
    sourceSessionId: string,
    params: SendMessageParams,
  ): Promise<{ messages: Array<MessageReceipt> }>;

  /**
   * Read source-visible message receipts without long polling.
   * @param sourceSessionId - The source session ID.
   * @param params - The optional message ID and zero wait duration.
   * @returns The selected message receipt or all live receipts.
   * @throws BotMessagingError for an invalid source context or query.
   */
  messageStatus(
    sourceSessionId: string,
    params?: MessageStatusParams,
  ): Promise<{ messages: Array<MessageReceipt> }>;

  /**
   * List owned and message-opened threads visible to the source bot.
   * @param sourceSessionId - The source session ID.
   * @returns The threads and their message receipts.
   * @throws BotMessagingError if the source context is invalid.
   */
  listThreads(sourceSessionId: string): Promise<{ threads: Array<ThreadListing> }>;

  /**
   * Serialize recovery of interrupted execution and result delivery.
   */
  recover(): Promise<void>;

  /**
   * Serialize one maintenance, dispatch, and result-delivery pass.
   */
  tick(): Promise<void>;
  // Forward session events after durable turn persistence; generation fences stale runtimes.

  /**
   * Forward events after durable turn persistence, fencing stale runtime generations.
   * @param sessionId - The emitting session ID.
   * @param generation - The emitting runtime generation.
   * @param event - The observed runtime event.
   */
  onSessionEvent(sessionId: string, generation: string, event: BotSessionEvent): Promise<void>;

  /**
   * Recover durable messages and start periodic worker ticks.
   * @throws An error if initial recovery or processing fails.
   */
  start(): Promise<void>;

  /**
   * Stop future worker ticks and wait for queued work.
   */
  stop(): Promise<void>;
}
