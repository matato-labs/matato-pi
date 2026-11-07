/** Shared desktop/web HTTP contract. No Electron or backend imports.
 * All /api/ui responses are JSON; mutations may return 204. Errors: {error?: string,
 * errors?: Record<string, string[]>}. IDs/timestamps retain their SQLite/API forms.
 * GET agents?include_archived=true -> {agents}; POST/PATCH -> {agent}; DELETE -> 204.
 * GET sessions?agent_id=&search=&archived=false&page=1 -> {sessions,total,page,page_size}.
 * Pages are 1-based; preserve the baseline page_size of 50.
 * POST sessions {agent_id: number} -> existing canonical {session: SessionRecord}; PATCH name -> {session}.
 * GET sessions/:id/snapshot -> {sequence,view,metadata?: SessionRecord}; read never opens Pi.
 * POST sessions/:id/open|stop -> 204; command receives Command directly and opens Pi lazily;
 * prompt/follow_up/legacy steer all use durable turns, not raw RPC. respond receives DialogResponse.
 * GET settings -> {configuration,secrets_configured}; PATCH receives Configuration directly.
 * GET models?session_id=... -> {models,thinking_levels?}; includes current model if unavailable.
 * Session thinking_levels must be queried from Pi for the selected model (not the global enum).
 * GET secrets -> {secrets,configured}; PUT secrets/:key {value}; DELETE secrets/:key.
 * GET connections -> {connections}; POST/PATCH -> {connection}; payload ConnectionInput.
 * POST connections/:id/connect|disconnect; DELETE revokes credentials and authority.
 * Retained revoked connections return credentials_configured:false (never secret values).
 * GET diagnostics -> Diagnostics. Secrets/tokens must NEVER be echoed in these responses.
 * WS /api/ui/events?session_id=... -> SnapshotEvent, full semantic views, monotonically
 * increasing sequence. Snapshot on subscription/reconnect; change on updates. Gaps refetch.
 * Oversized views send a bounded resync invalidation instead; fetch the full HTTP snapshot.
 * Optional editor_text carries a unique id to apply a hint once; title is the latest title hint.
 * /api/automations uses the EXISTING exact snake_case payload/envelopes, never /api/ui.
 */
export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export const thinkingLevels: Array<ThinkingLevel> = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

export interface Model {
  provider: string;
  id: string;
  name?: string;
  thinking_levels?: Array<ThinkingLevel>;
}

export interface AgentInput {
  name: string;
  instructions: string;
  avatar_ref: string | null;
  model: string | null;
  thinking_level: ThinkingLevel | null;
}

export interface BotGroup {
  id: number;
  name: string;
}

export interface Agent extends AgentInput {
  bot_group_id: number | null;
  is_main: boolean;
  has_unread?: boolean;
  id: number;
  archived_at: string | null;
  deleted_at: string | null;
}

export interface Configuration {
  model: string | null;
  thinking_level: ThinkingLevel;
  timezone: string;
}

export interface SessionRecord {
  unread_turn_ids?: Array<string>;
  id: string;
  name: string | null;
  agent_id: number;
  status: string;
  pinned_at?: string | null;
  archived_at?: string | null;
  source?: string;
  updated_at?: string;
  automation_id?: number | null;
}

export interface SessionPage {
  sessions: Array<SessionRecord>;
  total: number;
  page: number;
  page_size: number;
}

export interface AutomationInput {
  job_name: string;
  agent_id: number;
  enabled: boolean;
  schedule: string;
  user_prompt: string;
  can_overlap: boolean;
}

export interface Automation extends AutomationInput {
  id: number;
  session_id: string;
}

export type MessageBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string }
  | { type: 'toolCall'; id: string; name?: string; arguments?: string }
  | { type: 'image'; data: string; mimeType: string };

export interface Message {
  role: string;
  content?: string | Array<MessageBlock>;
  summary?: string;
  timestamp?: number;
  stopReason?: string;
  errorMessage?: string;
}

export interface Tool {
  id: string;
  name: string;
  args: string;
  result: { content: Array<{ type: 'text'; text: string }> } | null;
  status: 'preparing' | 'running' | 'done';
  error: boolean;
}

export interface SlashCommand {
  name: string;
  description?: string;
  source?: string;
  sourceInfo?: { path?: string; scope?: string };
}

export interface ExtensionDialog {
  id: string;
  method: 'select' | 'confirm' | 'input' | 'editor';
  title: string;
  message?: string;
  options?: Array<string>;
  prefill?: string;
  placeholder?: string;
}

export type SessionStatus =
  | 'starting'
  | 'settled'
  | 'working'
  | 'waiting_for_input'
  | 'retrying'
  | 'compacting'
  | 'stopped'
  | 'interrupted'
  | 'failed';

export interface SessionView {
  status: SessionStatus;
  messages: Array<Message>;
  partial?: {
    blocks: Record<string, { type: 'text' | 'thinking' | 'tool_call'; content: string }>;
  };
  tools?: Record<string, Tool>;
  tool_order?: Array<string>;
  queue?: { steering: Array<string>; followUp: Array<string> };
  dialog?: ExtensionDialog | null;
  notices?: Array<{ message: string; type?: string }>;
  model?: Model | null;
  thinking_level?: ThinkingLevel | null;
  session_file?: string | null;
  session_id?: string | null;
  error?: string | null;
  commands?: Array<SlashCommand>;
  commands_error?: string | null;
  last_run_duration?: number | null;
  available_models?: Array<Model>;
  thinking_levels?: Array<ThinkingLevel>;
  editor_text?: { id: string; text: string } | null;
  title?: string | null;
}

export interface Snapshot {
  sequence: number;
  view: SessionView;
  metadata?: SessionRecord;
}

export type SnapshotEvent =
  | (Snapshot & { type: 'snapshot' | 'change'; session_id?: string })
  | { type: 'resync'; sequence: number; session_id?: string };

export type Command =
  | { type: 'prompt' | 'steer' | 'follow_up'; message: string }
  | { type: 'abort' }
  | { type: 'set_model'; provider: string; modelId: string }
  | { type: 'set_thinking_level'; level: ThinkingLevel };

export type DialogResponse = { type: 'extension_ui_response'; id: string } & (
  | { confirmed: boolean }
  | { cancelled: true }
  | { value: string }
);

export interface Secret {
  key: string;
  updated_at: string;
}

export type Provider = 'telegram' | 'discord';

export interface ConnectionInput {
  provider: Provider;
  bot_token?: string;
  allowed_sender_ids: Array<string>;
}

export interface Connection {
  id: number;
  provider: Provider;
  state: string;
  allowed_sender_ids: Array<string>;
  allowed_destination_ids: Array<string>;
  credentials_configured?: boolean;
  bot_id?: string | null;
  bot_username?: string | null;
  last_error?: string | null;
  epoch?: number;
}

export interface Diagnostics {
  status: string;
  uptime_seconds: number;
  version?: string;
  memory?: { rss: number; heap_used: number; heap_total: number };
  sessions: { active: number; total: number };
  workers: Array<{ name: string; state: string; pending?: number; last_error?: string | null }>;
  logs: Array<{ timestamp: string; level: string; message: string }>;
  metrics?: Array<{ name: string; value: number; unit?: string }>;
  database?: { status: string; size_bytes?: number };
  telemetry?: { enabled: boolean; status?: string };
}

interface ErrorBody {
  error?: string;
  errors?: Record<string, Array<string>>;
}

export class ApiError extends Error {
  /**
   * Preserve the HTTP status and field errors for form feedback.
   * @param message - User-facing request failure.
   * @param status - HTTP response status.
   * @param fields - Validation messages keyed by input field.
   * @returns An error with response details.
   */
  constructor(
    message: string,
    public readonly status: number,
    public readonly fields: Record<string, Array<string>> = {},
  ) {
    super(message);
  }
}

/**
 * Get a nonempty request failure message.
 * @param error - Request failure to display.
 * @returns The error message or a retry instruction.
 */
export function errorMessage(error: Error): string {
  return error.message || 'Request failed. Please try again.';
}

function responseError(text: string, status: number): ApiError {
  let detail: ErrorBody = {};

  try {
    detail = JSON.parse(text) as ErrorBody;
  } catch {
    /* Proxy errors need not be JSON. */
  }

  const fields = detail.errors ?? {};
  const message = Object.entries(fields)
    .map(([field, messages]) => `${field}: ${messages.join(', ')}`)
    .join('; ');

  return new ApiError(
    detail.error || message || `Request failed (${status}). Please try again.`,
    status,
    fields,
  );
}

async function request<T>(
  path: string,
  method = 'GET',
  body?: object,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    ...(signal ? { signal } : {}),
  });
  const text = await response.text();

  if (!response.ok) throw responseError(text, response.status);

  return (text ? JSON.parse(text) : undefined) as T;
}

const base = '/api/ui';

const part = (id: string | number) => encodeURIComponent(String(id));

export const api = {
  /**
   * List agent profiles, optionally including archived agents.
   * @param archived - Whether to include archived profiles.
   * @returns The agent collection.
   */
  botGroups: () => request<{ groups: Array<BotGroup> }>(`${base}/bot-groups`),

  createBotGroup: (name: string) =>
    request<{ group: BotGroup }>(`${base}/bot-groups`, 'POST', { name }),

  moveBot: (id: number, bot_group_id: number | null, is_main: boolean) =>
    request<{ agent: Agent }>(`${base}/agents/${id}`, 'PATCH', { bot_group_id, is_main }),

  agents: (archived = false) =>
    request<{ agents: Array<Agent> }>(`${base}/agents?include_archived=${archived}`),

  /**
   * Create or update an agent profile.
   * @param value - Complete profile fields.
   * @param id - Existing agent ID; omit to create.
   * @returns The saved profile.
   */
  saveAgent: (value: AgentInput, id?: number) =>
    request<{ agent: Agent }>(`${base}/agents${id ? `/${id}` : ''}`, id ? 'PATCH' : 'POST', value),

  /**
   * Stop and hide a bot, its conversations, and its automations; retain records and files.
   * @param id - Agent ID.
   * @returns Completion of the deletion request.
   */
  deleteAgent: (id: number) => request<void>(`${base}/agents/${id}`, 'DELETE'),

  /**
   * List a filtered page of conversation metadata.
   * @param filter - Agent, search, archive, and one-based page filters.
   * @param signal - Optional cancellation signal.
   * @returns Conversation records and pagination totals.
   */
  sessions: (
    filter: { agentId: number | null; search: string; archived: boolean; page: number },
    signal?: AbortSignal,
  ) =>
    request<SessionPage>(
      `${base}/sessions?${new URLSearchParams({ agent_id: filter.agentId === null ? '' : String(filter.agentId), search: filter.search, archived: String(filter.archived), page: String(filter.page) })}`,
      'GET',
      undefined,
      signal,
    ),

  /**
   * Get or create the agent's canonical conversation.
   * @param agentId - Owning agent ID.
   * @returns The canonical conversation metadata.
   */
  createSession: (agentId: number) =>
    request<{ session: SessionRecord }>(`${base}/sessions`, 'POST', { agent_id: agentId }),

  /**
   * Rename a conversation.
   * @param id - Conversation ID.
   * @param value - Name to save; null clears it.
   * @returns Updated conversation metadata.
   */
  updateSession: (id: string, value: Pick<SessionRecord, 'name'>) =>
    request<{ session: SessionRecord }>(`${base}/sessions/${part(id)}`, 'PATCH', value),

  /**
   * Read conversation state without opening Pi.
   * @param id - Conversation ID.
   * @param signal - Optional cancellation signal.
   * @returns The semantic view, sequence, and optional metadata.
   */
  snapshot: (id: string, signal?: AbortSignal) =>
    request<Snapshot>(`${base}/sessions/${part(id)}/snapshot`, 'GET', undefined, signal),

  /**
   * Open or resume Pi for a conversation.
   * @param id - Conversation ID.
   * @returns Completion of the open request.
   */
  openSession: (id: string) => request<void>(`${base}/sessions/${part(id)}/open`, 'POST'),

  /** Mark only the completed answers included in the displayed snapshot as read. */
  readAnswers: (id: string, turnIds: Array<string>) =>
    request<{ session: SessionRecord }>(`${base}/sessions/${part(id)}/read`, 'POST', {
      turn_ids: turnIds,
    }),

  /**
   * Stop Pi while preserving conversation history.
   * @param id - Conversation ID.
   * @returns Completion of the stop request.
   */
  stopSession: (id: string) => request<void>(`${base}/sessions/${part(id)}/stop`, 'POST'),

  /**
   * Submit a conversation command, opening Pi lazily when needed.
   * @param id - Conversation ID.
   * @param value - Prompt, cancellation, or model command.
   * @returns Completion of command submission.
   */
  command: (id: string, value: Command) =>
    request<void>(`${base}/sessions/${part(id)}/command`, 'POST', value),

  /**
   * Answer a pending extension dialog.
   * @param id - Conversation ID.
   * @param value - Dialog response with its correlation ID.
   * @returns Completion of response submission.
   */
  respond: (id: string, value: DialogResponse) =>
    request<void>(`${base}/sessions/${part(id)}/respond`, 'POST', value),

  /**
   * Read project defaults and secret-storage availability.
   * @returns Configuration and the secret-storage status.
   */
  settings: () =>
    request<{ configuration: Configuration; secrets_configured: boolean }>(`${base}/settings`),

  /**
   * Replace the project defaults.
   * @param value - Complete default configuration.
   * @returns Completion of the settings update.
   */
  saveSettings: (value: Configuration) => request<void>(`${base}/settings`, 'PATCH', value),

  /**
   * List available models and session-specific thinking levels.
   * @param sessionId - Optional live conversation to query.
   * @returns Models and any supported thinking levels.
   */
  models: (sessionId?: string) =>
    request<{ models: Array<Model>; thinking_levels?: Array<ThinkingLevel> }>(
      `${base}/models${sessionId ? `?session_id=${part(sessionId)}` : ''}`,
    ),

  /**
   * List secret metadata without exposing values.
   * @returns Saved keys, update times, and storage availability.
   */
  secrets: () => request<{ secrets: Array<Secret>; configured: boolean }>(`${base}/secrets`),

  /**
   * Store an encrypted secret.
   * @param key - Secret key.
   * @param value - Plaintext value sent only in the request body.
   * @returns Completion of the secret update.
   */
  putSecret: (key: string, value: string) =>
    request<void>(`${base}/secrets/${part(key)}`, 'PUT', { value }),

  /**
   * Permanently delete a saved secret.
   * @param key - Secret key.
   * @returns Completion of the deletion.
   */
  deleteSecret: (key: string) => request<void>(`${base}/secrets/${part(key)}`, 'DELETE'),

  /**
   * List integration state without returning credentials.
   * @returns Configured channel connections.
   */
  connections: () => request<{ connections: Array<Connection> }>(`${base}/connections`),

  /**
   * Create or update an integration's credentials and routing.
   * @param value - Provider, sender allow list, destination, and optional token.
   * @param id - Existing connection ID; omit to create.
   * @returns The saved connection without its token.
   */
  saveConnection: (value: ConnectionInput, id?: number) =>
    request<{ connection: Connection }>(
      `${base}/connections${id ? `/${id}` : ''}`,
      id ? 'PATCH' : 'POST',
      value,
    ),

  /**
   * Connect a saved integration.
   * @param id - Connection ID.
   * @returns Completion of the connection request.
   */
  connect: (id: number) => request<void>(`${base}/connections/${id}/connect`, 'POST'),

  /**
   * Disconnect an integration without revoking its credentials.
   * @param id - Connection ID.
   * @returns Completion of the disconnection request.
   */
  disconnect: (id: number) => request<void>(`${base}/connections/${id}/disconnect`, 'POST'),

  /**
   * Revoke integration credentials and sending authority.
   * @param id - Connection ID.
   * @returns Completion of the revocation request.
   */
  revokeConnection: (id: number) => request<void>(`${base}/connections/${id}`, 'DELETE'),

  /**
   * Read runtime health, workers, metrics, and recent logs.
   * @returns The current diagnostics snapshot.
   */
  diagnostics: () => request<Diagnostics>(`${base}/diagnostics`),

  /**
   * List scheduled jobs through the automation API.
   * @returns The saved automation collection.
   */
  automations: () => request<{ automations: Array<Automation> }>('/api/automations'),

  /**
   * Create a scheduled job or patch an existing job.
   * @param value - Complete creation fields or mutable update fields.
   * @param id - Existing automation ID; omit to create.
   * @returns The saved automation.
   */
  saveAutomation: (
    value: AutomationInput | Partial<Omit<AutomationInput, 'agent_id'>>,
    id?: number,
  ) =>
    request<{ automation: Automation }>(
      `/api/automations${id ? `/${id}` : ''}`,
      id ? 'PATCH' : 'POST',
      value,
    ),

  /**
   * Delete a scheduled job while preserving its conversation.
   * @param id - Automation ID.
   * @returns Completion of the deletion.
   */
  deleteAutomation: (id: number) => request<void>(`/api/automations/${id}`, 'DELETE'),
};

/**
 * Build a same-origin live-update URL using the page's secure transport.
 * @param sessionId - Optional session subscription filter.
 * @returns The absolute WebSocket URL.
 */
export function eventsUrl(sessionId?: string): string {
  const url = new URL('/api/ui/events', window.location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';

  if (sessionId) url.searchParams.set('session_id', sessionId);

  return url.href;
}
