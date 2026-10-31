/** Shared desktop/web HTTP contract. No Electron or backend imports.
 * All /api/ui responses are JSON; mutations may return 204. Errors: {error?: string,
 * errors?: Record<string, string[]>}. IDs/timestamps retain their SQLite/API forms.
 * GET agents?include_archived=true -> {agents}; POST/PATCH -> {agent}; archive POST.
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
export interface Agent extends AgentInput {
  id: number;
  archived_at: string | null;
}
export interface Configuration {
  model: string | null;
  thinking_level: ThinkingLevel;
  timezone: string;
}
export interface SessionRecord {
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
  target_channel_id: string;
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
  constructor(
    message: string,
    public readonly status: number,
    public readonly fields: Record<string, Array<string>> = {},
  ) {
    super(message);
  }
}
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
  agents: (archived = false) =>
    request<{ agents: Array<Agent> }>(`${base}/agents?include_archived=${archived}`),
  saveAgent: (value: AgentInput, id?: number) =>
    request<{ agent: Agent }>(`${base}/agents${id ? `/${id}` : ''}`, id ? 'PATCH' : 'POST', value),
  archiveAgent: (id: number) => request<void>(`${base}/agents/${id}/archive`, 'POST'),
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
  createSession: (agentId: number) =>
    request<{ session: SessionRecord }>(`${base}/sessions`, 'POST', { agent_id: agentId }),
  updateSession: (id: string, value: Pick<SessionRecord, 'name'>) =>
    request<{ session: SessionRecord }>(`${base}/sessions/${part(id)}`, 'PATCH', value),
  snapshot: (id: string, signal?: AbortSignal) =>
    request<Snapshot>(`${base}/sessions/${part(id)}/snapshot`, 'GET', undefined, signal),
  openSession: (id: string) => request<void>(`${base}/sessions/${part(id)}/open`, 'POST'),
  stopSession: (id: string) => request<void>(`${base}/sessions/${part(id)}/stop`, 'POST'),
  command: (id: string, value: Command) =>
    request<void>(`${base}/sessions/${part(id)}/command`, 'POST', value),
  respond: (id: string, value: DialogResponse) =>
    request<void>(`${base}/sessions/${part(id)}/respond`, 'POST', value),
  settings: () =>
    request<{ configuration: Configuration; secrets_configured: boolean }>(`${base}/settings`),
  saveSettings: (value: Configuration) => request<void>(`${base}/settings`, 'PATCH', value),
  models: (sessionId?: string) =>
    request<{ models: Array<Model>; thinking_levels?: Array<ThinkingLevel> }>(
      `${base}/models${sessionId ? `?session_id=${part(sessionId)}` : ''}`,
    ),
  secrets: () => request<{ secrets: Array<Secret>; configured: boolean }>(`${base}/secrets`),
  putSecret: (key: string, value: string) =>
    request<void>(`${base}/secrets/${part(key)}`, 'PUT', { value }),
  deleteSecret: (key: string) => request<void>(`${base}/secrets/${part(key)}`, 'DELETE'),
  connections: () => request<{ connections: Array<Connection> }>(`${base}/connections`),
  saveConnection: (value: ConnectionInput, id?: number) =>
    request<{ connection: Connection }>(
      `${base}/connections${id ? `/${id}` : ''}`,
      id ? 'PATCH' : 'POST',
      value,
    ),
  connect: (id: number) => request<void>(`${base}/connections/${id}/connect`, 'POST'),
  disconnect: (id: number) => request<void>(`${base}/connections/${id}/disconnect`, 'POST'),
  revokeConnection: (id: number) => request<void>(`${base}/connections/${id}`, 'DELETE'),
  diagnostics: () => request<Diagnostics>(`${base}/diagnostics`),
  automations: () => request<{ automations: Array<Automation> }>('/api/automations'),
  saveAutomation: (
    value: AutomationInput | Partial<Omit<AutomationInput, 'agent_id'>>,
    id?: number,
  ) =>
    request<{ automation: Automation }>(
      `/api/automations${id ? `/${id}` : ''}`,
      id ? 'PATCH' : 'POST',
      value,
    ),
  deleteAutomation: (id: number) => request<void>(`/api/automations/${id}`, 'DELETE'),
};
export function eventsUrl(sessionId?: string): string {
  const url = new URL('/api/ui/events', window.location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  if (sessionId) url.searchParams.set('session_id', sessionId);
  return url.href;
}
