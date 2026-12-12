import type { AttachmentUpload } from './attachments.ts';

/** Shared desktop/web HTTP contract. No Electron or backend imports.
 * /api/ui responses are JSON except speech playback (audio); mutations may return 204. Errors: {error?: string,
 * errors?: Record<string, string[]>}. IDs/timestamps retain their SQLite/API forms.
 * GET agents?include_archived=true -> {agents}; POST/PATCH -> {agent}; DELETE -> 204.
 * GET sessions?agent_id=&search=&archived=false&page=1 -> {sessions,total,page,page_size}.
 * Pages are 1-based; preserve the baseline page_size of 50.
 * POST sessions {agent_id: number} -> existing canonical {session: SessionRecord}; PATCH name -> {session}.
 * GET sessions/:id/snapshot -> {sequence,view,metadata?: SessionRecord}; read never opens Pi.
 * POST sessions/:id/open|stop -> 204; command receives Command directly and opens Pi lazily;
 * prompt/follow_up/legacy steer all use durable turns, not raw RPC. respond receives DialogResponse.
 * DELETE sessions/:id/queue/:turnId cancels only an owned web turn that is still queued.
 * Optional queued_turns identifies durable entries appended to queue.followUp.
 * GET settings -> {configuration,secrets_configured}; PATCH receives Configuration directly.
 * GET models?session_id=... -> {models,thinking_levels?}; includes current model if unavailable.
 * Session thinking_levels must be queried from Pi for the selected model (not the global enum).
 * GET secrets -> {secrets,configured}; PUT secrets/:key {value}; DELETE secrets/:key.
 * Names preserve 1–255 graphemes; dot-only names use secrets/_?key=. (or ..).
 * PUT with If-None-Match: * requires a new name; existing names return 412.
 * GET connections -> {connections}; POST/PATCH -> {connection}; payload ConnectionInput.
 * POST connections/:id/connect|disconnect; DELETE revokes credentials and authority.
 * Retained revoked connections return credentials_configured:false (never secret values).
 * GET diagnostics -> Diagnostics. Secrets/tokens must NEVER be echoed in these responses.
 * WS /api/ui/events?session_id=... -> SnapshotEvent, sequenced semantic changes.
 * Bounded snapshot on subscription/reconnect; then incremental changes.
 * Send SessionReadRequest on the same socket for recovery and older history.
 * Oversized individual values report an error instead of an endless resync loop.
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
  role: string | null;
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
  is_working?: boolean;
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

/** Private management: /api/ui/webhooks. Tokens appear only on creation/rotation.
 * POST /api/webhooks/:id/events uses Authorization: Bearer <token> and JSON
 * {event_id?: string, payload: JSON}. A repeated event_id deduplicates the same payload;
 * different payloads return 409. Without event_id, each request queues a new turn.
 * Ingress is limited to 32 KB and returns 202 {turn_id, session_id}, not a model result.
 */
export interface WebhookInput {
  agent_id: number;
  name: string;
  instructions: string;
  enabled: boolean;
}

export interface Webhook extends WebhookInput {
  id: string;
  session_id: string;
  inserted_at: string;
  updated_at: string;
}

export interface WebhookSecret {
  webhook: Webhook;
  token: string;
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
  token_usage?: {
    total_tokens: number;
    context_tokens: number;
    context_limit: number | null;
    rotation_limit: number | null;
  };
  status: SessionStatus;
  interrupted?: boolean;
  tool_running?: boolean;
  run_started_at?: number | null;
  messages: Array<Message>;
  partial?: {
    blocks: Record<string, { type: 'text' | 'thinking' | 'tool_call'; content: string }>;
  };
  tools?: Record<string, Tool>;
  tool_order?: Array<string>;
  queue?: { steering: Array<string>; followUp: Array<string> };
  queued_turns?: Array<{ id: string; message: string; hasImages?: boolean }>;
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
  editor_text?: { id: string; text: string; hasImages?: boolean } | null;
  title?: string | null;
}

export interface Snapshot {
  /** Absolute semantic message offsets for opt-in history pages: [start, end). */
  history?: { start: number; end: number; total: number };
  sequence: number;
  view: SessionView;
  metadata?: SessionRecord;
}

export type SessionReadRequest =
  | { type: 'snapshot' }
  | { type: 'history'; request_id: number; before: number; limit: number };

export type SnapshotEvent =
  | (Snapshot & { type: 'snapshot'; session_id?: string })
  | (Snapshot & { type: 'history'; request_id: number; session_id?: string })
  | { type: 'error'; sequence: number; error: string; request_id?: number; session_id?: string }
  | {
      type: 'change';
      sequence: number;
      session_id?: string;
      change: SessionChange;
      metadata?: SessionRecord;
    }
  | { type: 'resync'; sequence: number; session_id?: string };

export type Command =
  | {
      type: 'prompt' | 'steer' | 'follow_up';
      message: string;
      attachments?: Array<AttachmentUpload>;
    }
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

export interface SessionChange {
  fields?: Partial<Omit<SessionView, 'messages' | 'partial' | 'tools' | 'tool_order'>>;
  messages?: Array<Message>;
  partial?: {
    reset?: boolean;
    blocks: Record<
      string,
      { type: 'text' | 'thinking' | 'tool_call'; content?: string; delta?: string }
    >;
  };
  tools?: Record<string, { value?: Tool; argsDelta?: string; resultDelta?: string }>;
  toolOrder?: Array<string>;
}
