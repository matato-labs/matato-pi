import type { Message, TurnInput } from '../sessions/index.js';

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
  get(id: string): BotMessage | null;
  list(query?: MessageQuery): Array<BotMessage>;
  insert(message: BotMessage): BotMessage;
  update(id: string, changes: MessageChanges): BotMessage;
  transaction<T>(operation: () => T): T;
}

export interface BotProfile {
  id: number;
  name: string;
  model: string | null;
  archivedAt: string | null;
}

export interface BotAgentsPort {
  get(id: number): Awaitable<BotProfile | null>;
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
  get(id: string): Awaitable<BotSession | null>;
  list(): Awaitable<Array<BotSession>>;
  // Nonarchived agent sessions, pinned/activity ordering, default limit 50.
  listForAgent(agentId: number): Awaitable<Array<BotSession>>;
  createForAgent(agentId: number): Awaitable<string>;
  open(id: string): Awaitable<void>;
  peerContext(id: string): Awaitable<BotPeerContext | null>;
  // The admitted turn, never a queued turn; uncertain ownership must remain visible.
  activeTurn(id: string): Awaitable<BotTurn | null>;
  // Must durably deduplicate the key and reject mismatched session, input or kind.
  submitTurn(
    sessionId: string,
    input: { message: string },
    source: {
      key: string;
      kind: 'bot_message' | 'bot_result';
    },
  ): Awaitable<SubmitResult>;
  turnBySource(key: string): Awaitable<BotTurn | null>;
  // Only failed turns with response.success === false may be reset to queued.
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
  onMessageQueued?: (message: BotMessage, sourceTurn: BotTurn) => void;
  now?: () => Date;
  newId?: () => string;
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
  listBots(sourceSessionId: string): Promise<{ bots: Array<BotListing> }>;
  sendMessage(
    sourceSessionId: string,
    params: SendMessageParams,
  ): Promise<{ messages: Array<MessageReceipt> }>;
  messageStatus(
    sourceSessionId: string,
    params?: MessageStatusParams,
  ): Promise<{ messages: Array<MessageReceipt> }>;
  listThreads(sourceSessionId: string): Promise<{ threads: Array<ThreadListing> }>;
  recover(): Promise<void>;
  tick(): Promise<void>;
  // Forward session events after durable turn persistence; generation fences stale runtimes.
  onSessionEvent(sessionId: string, generation: string, event: BotSessionEvent): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
}
