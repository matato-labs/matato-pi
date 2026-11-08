import type { Turn, TurnPatch, TurnStatus } from './turnTypes.ts';

import type { ChannelContext, HostContext } from './contextTypes.ts';

export type { ChannelContext, HostContext } from './contextTypes.ts';

export type { Turn, TurnPatch, TurnStatus } from './turnTypes.ts';

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | Array<JsonValue>
  | { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };

export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export type SessionStatus =
  | 'idle'
  | 'starting'
  | 'working'
  | 'waiting_for_input'
  | 'retrying'
  | 'compacting'
  | 'settled'
  | 'completed'
  | 'failed'
  | 'error'
  | 'interrupted'
  | 'stopped';

export type Session = {
  id: string;
  name: string;
  session_file: string | null;
  pi_session_id: string | null;
  agent_id: number;
  source: string;
  status: SessionStatus;
  pinned_at: string | null;
  archived_at: string | null;
  last_activity_at: string | null;
  created_at: string;
  updated_at: string;
};

export type SessionRecord = Session & { unread_turn_ids: Array<string> };

export type SessionFilters = {
  agentId?: number | null;
  archived?: boolean;
  search?: string;
  limit?: number;
  offset?: number;
};

export type SessionPatch = Partial<Omit<Session, 'id' | 'created_at' | 'updated_at'>>;

export type AgentProfile = {
  id: number;
  name: string;
  instructions: string;
  model: string | null;
  thinking_level: ThinkingLevel | null;
  archived_at: string | null;
};

export type Model = {
  id: string;
  provider: string;
  name?: string;
  reasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  input?: Array<string>;
  api?: string;
  baseUrl?: string;
  cost?: JsonObject;
};

export type ImageInput = {
  type?: 'image';
  data: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
};

export type TurnInput = {
  message: string;
  images?: Array<ImageInput>;
  channelContext?: ChannelContext;
};

export type ContentBlock =
  | { type: 'text'; text: string; textSignature?: string }
  | {
      type: 'thinking';
      thinking: string;
      thinkingSignature?: string;
      redacted?: boolean;
    }
  | { type: 'image'; data: string; mimeType: string }
  | {
      type: 'toolCall';
      id: string;
      name: string;
      arguments: JsonValue;
      thoughtSignature?: string;
    };

export type Message = {
  role: string;
  content?: string | Array<ContentBlock>;
  timestamp?: number;
  stopReason?: string;
  errorMessage?: string;
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  provider?: string;
  model?: string;
  api?: string;
  usage?: JsonObject;
  thinkingLevel?: ThinkingLevel;
  details?: JsonValue;
  customType?: string;
  display?: boolean;
  summary?: string;
  command?: string;
  output?: string;
  exitCode?: number;
  cancelled?: boolean;
  truncated?: boolean;
};

export type ToolResult = { content: Array<ContentBlock>; details?: JsonValue };

export type DiscoverableCommand = {
  name: string;
  description?: string;
  source?: string;
  sourceInfo?: {
    path?: string;
    scope?: string;
    source?: string;
    origin?: string;
    baseDir?: string;
  };
};

export type RpcData = {
  disposition?: 'handled' | 'queued' | 'started';
  messages?: Array<Message>;
  commands?: Array<DiscoverableCommand>;
  models?: Array<Model>;
  levels?: Array<ThinkingLevel>;
  model?: Model | null;
  thinkingLevel?: ThinkingLevel;
  sessionFile?: string | null;
  sessionId?: string;
  isStreaming?: boolean;
  isCompacting?: boolean;
  steering?: Array<string>;
  followUp?: Array<string>;
  level?: ThinkingLevel;
  id?: string;
  provider?: string;
  name?: string;
  reasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  text?: string | null;
  cancelled?: boolean;
  entries?: Array<JsonObject>;
  leafId?: string | null;
  tree?: Array<JsonObject>;
};

export type RpcResponse = {
  type: 'response';
  id?: string;
  command?: string;
  success: boolean;
  data?: RpcData | null;
  error?: string;
};

export type RpcCommand =
  | ({
      type: 'prompt' | 'steer' | 'follow_up';
      streamingBehavior?: 'steer' | 'followUp';
      hostContext?: HostContext;
    } & TurnInput)
  | {
      type:
        | 'abort'
        | 'clear_queue'
        | 'get_state'
        | 'get_messages'
        | 'get_commands'
        | 'get_available_models'
        | 'get_available_thinking_levels'
        | 'cycle_model'
        | 'cycle_thinking_level'
        | 'abort_retry'
        | 'get_last_assistant_text'
        | 'get_tree';
    }
  | { type: 'set_model'; provider: string; modelId: string }
  | { type: 'set_thinking_level'; level: ThinkingLevel }
  | { type: 'set_session_name'; name: string }
  | {
      type: 'set_steering_mode' | 'set_follow_up_mode';
      mode: 'all' | 'one-at-a-time';
    }
  | { type: 'set_auto_retry' | 'set_auto_compaction'; enabled: boolean }
  | { type: 'compact'; customInstructions?: string }
  | { type: 'get_entries'; since?: string };

export type DialogRequest = {
  type: 'extension_ui_request';
  id: string;
  method:
    | 'select'
    | 'confirm'
    | 'input'
    | 'editor'
    | 'notify'
    | 'setTitle'
    | 'set_editor_text'
    | 'setStatus'
    | 'setWidget';
  title?: string;
  message?: string;
  options?: Array<string>;
  prefill?: string;
  placeholder?: string;
  timeout?: number;
  text?: string;
  notifyType?: string;
  statusKey?: string;
  statusText?: string;
  widgetKey?: string;
  widgetLines?: Array<string>;
  widgetPlacement?: string;
};

export type DialogResponse = { type: 'extension_ui_response'; id: string } & (
  | { value: string }
  | { confirmed: boolean }
  | { cancelled: true }
);

export type PartialEvent = {
  type: string;
  contentIndex?: number;
  delta?: string;
  content?: string;
  id?: string;
  toolName?: string;
  toolCall?: { id?: string; name: string; arguments: JsonValue };
};

export type PiEvent =
  | {
      type:
        | 'agent_start'
        | 'agent_end'
        | 'agent_settled'
        | 'turn_start'
        | 'turn_end'
        | 'compaction_start'
        | 'compaction_end'
        | 'auto_retry_start'
        | 'auto_retry_end'
        | 'summarization_retry_scheduled'
        | 'summarization_retry_attempt_start'
        | 'summarization_retry_finished';
      aborted?: boolean;
    }
  | { type: 'queue_update'; steering?: Array<string>; followUp?: Array<string> }
  | { type: 'message_start' | 'message_end'; message: Message }
  | { type: 'message_update'; assistantMessageEvent: PartialEvent }
  | {
      type: 'tool_execution_start' | 'tool_execution_update' | 'tool_execution_end';
      toolCallId: string;
      toolName?: string;
      args?: JsonValue;
      partialResult?: ToolResult;
      result?: ToolResult;
      isError?: boolean;
    }
  | DialogRequest
  | { type: 'extension_error'; error: string }
  | { type: 'thinking_level_changed'; level: ThinkingLevel }
  | { type: 'session_info_changed'; name?: string }
  | { type: 'entry_appended'; entry: JsonObject };

export type ToolView = {
  id: string;
  name: string;
  args: string;
  result: ToolResult | null;
  status: 'preparing' | 'running' | 'done';
  error: boolean;
};

export type SessionView = {
  status: SessionStatus;
  interrupted: boolean;
  messages: Array<Message>;
  partial: {
    blocks: Record<number, { type: 'text' | 'thinking' | 'tool_call'; content: string }>;
  };
  tools: Record<string, ToolView>;
  tool_order: Array<string>;
  queue: { steering: Array<string>; followUp: Array<string> };
  queued_turns?: Array<{ id: string; message: string }>;
  dialog: DialogRequest | null;
  notices: Array<DialogRequest>;
  model: Model | null;
  thinking_level: ThinkingLevel | null;
  editor_text: { id: string; text: string } | null;
  title: string | null;
  session_file: string | null;
  session_id: string | null;
  error: string | null;
  commands: Array<DiscoverableCommand>;
  commands_error: string | null;
  run_started_at: number | null;
  last_run_duration: number | null;
};

export type Snapshot = { sequence: number; view: SessionView };

export type SessionUpdate =
  | { type: 'event'; event: PiEvent }
  | { type: 'hint'; event: DialogRequest }
  | { type: 'snapshot'; snapshot: Snapshot }
  | { type: 'resync' }
  | { type: 'dialog_cleared' }
  | { type: 'command_error' | 'commands_failed' | 'exit'; error: string }
  | { type: 'commands_ready'; commands: Array<DiscoverableCommand> }
  | { type: 'turn'; turn: Turn };

export type SessionNotification = {
  sessionId: string;
  sequence: number;
  update: SessionUpdate;
};

/**
 * Consume a sequenced session notification.
 * @param notification - The cloned session update and its sequence.
 * @returns Nothing, or a promise that settles when delivery completes.
 */
export type SessionListener = (notification: SessionNotification) => void | Promise<void>;

export type PeerContext = {
  agent_id: number | null;
  generation: string;
  status: SessionStatus;
};

/** Synchronous repository operations must commit atomically before returning. */
export interface SessionsRepository {
  /**
   * Find persisted session metadata.
   * @param id - The session ID.
   * @returns The session, or null when absent.
   */
  get(id: string): SessionRecord | null;

  /**
   * List sessions matching catalog filters.
   * @param filters - The optional owner, archive, search, and pagination filters.
   * @returns The matching sessions.
   */
  list(filters?: SessionFilters): Array<SessionRecord>;

  /** List agents with unread answers across all their sessions. */
  unreadAgentIds(): Array<number>;

  /** Mark only eligible turns owned by this session read; return whether anything changed. */
  markRead(id: string, turnIds: Array<string>): boolean;

  /**
   * Persist a complete session record.
   * @param session - The session metadata to insert.
   * @returns The inserted session.
   */
  insert(session: Session): Session;

  /**
   * Persist changed session metadata.
   * @param id - The session ID.
   * @param patch - The metadata fields to change.
   * @returns The updated session.
   */
  update(id: string, patch: SessionPatch): Session;

  /**
   * Find the standing session for an agent.
   * @param agentId - The owning agent ID.
   * @returns The standing session, or null when absent.
   */
  forAgent(agentId: number): Session | null;

  /**
   * Find the session owning a transcript.
   * @param path - The canonical transcript path.
   * @returns The owning session, or null when absent.
   */
  byTranscript(path: string): Session | null;

  /**
   * Check references before stopping a session for deletion.
   * @param id - The session ID.
   * @throws An error if the session cannot be deleted.
   */
  assertDeletable(id: string): void;

  /**
   * Delete a session with a final reference check at commit.
   * @param id - The session ID.
   * @throws An error if references prevent deletion.
   */
  delete(id: string): void;

  /**
   * Mark sessions with lost runtimes as interrupted during startup.
   */
  markInterrupted(): void;

  /**
   * Commit synchronous repository work atomically.
   * @param work - The operations that must commit together.
   * @returns The work result.
   * @throws The work error, after rolling back its changes.
   */
  transaction<T>(work: () => T): T;

  /**
   * Persist a queued turn, deduplicating its source key.
   * @param turn - The complete queued turn record.
   * @returns The new or matching existing turn.
   * @throws An error if the source key conflicts with existing input or ownership.
   */
  enqueue(turn: Turn): Turn;

  /**
   * Find a durable turn.
   * @param id - The turn ID.
   * @returns The turn, or null when absent.
   */
  getTurn(id: string): Turn | null;

  /**
   * Find a turn by its durable deduplication key.
   * @param key - The source key.
   * @returns The matching turn, or null when absent.
   */
  bySource(key: string): Turn | null;

  /**
   * List durable turns, optionally restricted to a session.
   * @param sessionId - The optional owning session ID.
   * @returns The matching turns.
   */
  turns(sessionId?: string): Array<Turn>;

  /**
   * List unfinished turns, including uncertain admissions.
   * @param sessionId - The optional owning session ID.
   * @returns The matching unfinished turns.
   */
  pendingTurns(sessionId?: string): Array<Turn>;

  /**
   * Read queued web prompts for the session display queue.
   * @param sessionId - The session ID.
   * @returns The queued prompt texts.
   */
  queuedWebMessages(sessionId: string): Array<string>;

  /** Read queued web IDs and messages in insertion timestamp and ID order. */
  queuedWebTurns(sessionId: string): Array<{ id: string; message: string }>;

  /**
   * Atomically reserve an eligible queued turn for dispatch.
   * @param id - The turn ID.
   * @returns The claimed turn, or null if it cannot be admitted.
   */
  claim(id: string): Turn | null;

  /**
   * Apply a turn patch only when its current status matches the expected states.
   * @param id - The turn ID.
   * @param patch - The execution fields to change.
   * @param expected - The optional allowed current statuses.
   * @returns The updated turn, unchanged turn when the status does not match, or null when absent.
   */
  changeTurn(id: string, patch: TurnPatch, expected?: Array<TurnStatus>): Turn | null;
}

export interface TranscriptsPort {
  /**
   * Validate a transcript path for its source and resolve its canonical identity.
   * @param path - The requested transcript path.
   * @param source - The session source category.
   * @returns The validated canonical path.
   * @throws An error if the transcript path is unsafe or unavailable.
   */
  validate(path: string, source: string): string;

  /**
   * Create a transcript for a new runtime session.
   * @param sessionId - The application session ID.
   * @param piId - The Pi transcript identity.
   * @returns The created transcript path.
   * @throws An error if transcript creation fails.
   */
  create(sessionId: string, piId: string): string;

  /**
   * Remove a transcript created during an unsuccessful startup.
   * @param path - The newly created transcript path.
   */
  removeCreated(path: string): void;

  /**
   * Read persisted transcript history into display state.
   * @param session - The session metadata locating the transcript.
   * @returns The saved session view.
   * @throws An error if the transcript cannot be read safely.
   */
  read(session: Session): SessionView;
}

export type RuntimeStart = {
  session: Session;
  profile: AgentProfile | null;
  model: string | null;
  thinkingLevel: ThinkingLevel;
  generation: string;
  identity?: string;

  /**
   * Forward an event from the runtime being started.
   * @param event - The runtime event.
   */
  onEvent(event: PiEvent): void;

  /**
   * Report the runtime exit.
   * @param error - The exit description.
   */
  onExit(error: string): void;

  /**
   * Report runtime failure without confirming process exit.
   * @param error - The failure description.
   */
  onFailure?(error: string): void;
};

export interface PiRuntime {
  /**
   * Send a command and await its correlated runtime response.
   * @param command - The RPC command to send.
   * @returns The runtime response.
   * @throws An error if command delivery or response waiting fails.
   */
  request(command: RpcCommand): Promise<RpcResponse>;

  /**
   * Send a response to a pending extension interaction.
   * @param response - The dialog response.
   * @throws An error if response delivery fails.
   */
  respond(response: DialogResponse): Promise<void>;

  /**
   * Stop the runtime and confirm process termination.
   * @throws An error if termination cannot be confirmed.
   */
  stop(): Promise<void>;

  /**
   * Update the generation attached to subsequent runtime events.
   * @param generation - The new runtime generation.
   */
  setGeneration(generation: string): void;
}

export interface PiPort {
  /**
   * Start a runtime for persisted session metadata.
   * @param options - The session, resolved settings, generation, and event callbacks.
   * @returns The runtime command and shutdown handle.
   * @throws An error if the process cannot be started.
   */
  start(options: RuntimeStart): PiRuntime;

  /**
   * Discover available models without opening a session.
   * @returns The available model catalog.
   * @throws An error if model discovery fails.
   */
  discoverModels(): Promise<Array<Model>>;

  /**
   * Fence and close factory-owned discovery resources, leaving session stop handles independent.
   * @throws An error if discovery resources cannot be closed.
   */
  close(): Promise<void>;
}

export type SessionsDependencies = {
  repository: SessionsRepository;
  transcripts: TranscriptsPort;
  pi: PiPort;

  /**
   * Find the profile owning a session.
   * @param id - The agent ID.
   * @returns The profile, or null when absent.
   */
  getAgent(id: number): AgentProfile | null;

  /**
   * Resolve application defaults and agent runtime overrides.
   * @param profile - The owning profile, or null for application defaults.
   * @returns The effective model and thinking level.
   */
  resolveSettings(profile: AgentProfile | null): {
    model: string | null;
    thinkingLevel: ThinkingLevel;
  };

  /**
   * Supply the clock for persisted timestamps.
   * @returns The current date.
   */
  now?: () => Date;

  /**
   * Allocate a durable turn identifier.
   * @returns The new turn ID.
   */
  newTurnId?: () => string;

  scanIntervalMs?: number;
  autoStart?: boolean;

  /**
   * Report asynchronous runtime or listener failures.
   * @param error - The failure to report.
   */
  onError?: (error: Error) => void;

  /**
   * Observe runtime events after session and turn state processing.
   * @param sessionId - The emitting session ID.
   * @param generation - The runtime generation.
   * @param event - The runtime event.
   */
  onEvent?: (sessionId: string, generation: string, event: PiEvent) => void;

  /**
   * Observe a durable turn update.
   * @param turn - The updated turn.
   */
  onTurn?: (turn: Turn) => void;

  /**
   * Observe a runtime exit before runtime state removal.
   * @param sessionId - The exiting session ID.
   * @param generation - The exiting runtime generation.
   * @param error - The exit description.
   */
  onExit?: (sessionId: string, generation: string, error: string) => void;
};

export type CreateSessionOptions = {
  id?: string;
  name?: string;
  source?: string;
  identity?: string;
  start?: boolean;
  turn?: { sourceKey: string; sourceKind: string; input: TurnInput };
};

export type RegisterSession = {
  session_file: string;
  pi_session_id?: string | null;
  name?: string;
};
