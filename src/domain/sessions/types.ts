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
export type TurnInput = { message: string; images?: Array<ImageInput> };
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
export type TurnStatus =
  | 'queued'
  | 'dispatching'
  | 'running'
  | 'waiting'
  | 'uncertain'
  | 'completed'
  | 'failed'
  | 'cancelled';
export type Turn = {
  id: string;
  session_id: string;
  source_key: string;
  source_kind: string;
  input: TurnInput;
  status: TurnStatus;
  result: Message | null;
  response: RpcResponse | null;
  error: string | null;
  started_at: string | null;
  inserted_at: string;
  updated_at: string;
};
export type TurnPatch = Partial<
  Pick<Turn, 'status' | 'result' | 'response' | 'error' | 'started_at'>
>;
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
export type SessionListener = (notification: SessionNotification) => void | Promise<void>;
export type PeerContext = {
  agent_id: number | null;
  generation: string;
  status: SessionStatus;
};

/** Synchronous repository operations must commit atomically before returning. */
export interface SessionsRepository {
  get(id: string): Session | null;
  list(filters?: SessionFilters): Array<Session>;
  insert(session: Session): Session;
  update(id: string, patch: SessionPatch): Session;
  forAgent(agentId: number): Session | null;
  byTranscript(path: string): Session | null;
  assertDeletable(id: string): void;
  delete(id: string): void;
  markInterrupted(): void;
  transaction<T>(work: () => T): T;
  enqueue(turn: Turn): Turn;
  getTurn(id: string): Turn | null;
  bySource(key: string): Turn | null;
  turns(sessionId?: string): Array<Turn>;
  pendingTurns(sessionId?: string): Array<Turn>;
  queuedWebMessages(sessionId: string): Array<string>;
  claim(id: string): Turn | null;
  changeTurn(id: string, patch: TurnPatch, expected?: Array<TurnStatus>): Turn | null;
}
export interface TranscriptsPort {
  validate(path: string, source: string): string;
  create(sessionId: string, piId: string): string;
  removeCreated(path: string): void;
  read(session: Session): SessionView;
}
export type RuntimeStart = {
  session: Session;
  profile: AgentProfile | null;
  model: string | null;
  thinkingLevel: ThinkingLevel;
  generation: string;
  identity?: string;
  onEvent(event: PiEvent): void;
  onExit(error: string): void;
  onFailure?(error: string): void;
};
export interface PiRuntime {
  request(command: RpcCommand): Promise<RpcResponse>;
  respond(response: DialogResponse): Promise<void>;
  stop(): Promise<void>;
  setGeneration(generation: string): void;
}
export interface PiPort {
  start(options: RuntimeStart): PiRuntime;
  discoverModels(): Promise<Array<Model>>;
  /** Fence and close factory-owned discovery resources; session runtimes retain their own stop handles. */
  close(): Promise<void>;
}
export type SessionsDependencies = {
  repository: SessionsRepository;
  transcripts: TranscriptsPort;
  pi: PiPort;
  getAgent(id: number): AgentProfile | null;
  resolveSettings(profile: AgentProfile | null): {
    model: string | null;
    thinkingLevel: ThinkingLevel;
  };
  now?: () => Date;
  newTurnId?: () => string;
  scanIntervalMs?: number;
  autoStart?: boolean;
  onError?: (error: Error) => void;
  onEvent?: (sessionId: string, generation: string, event: PiEvent) => void;
  onTurn?: (turn: Turn) => void;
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
