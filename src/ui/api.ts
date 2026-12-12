import type {
  Agent,
  AgentInput,
  Automation,
  AutomationInput,
  BotGroup,
  Command,
  Configuration,
  Connection,
  ConnectionInput,
  DialogResponse,
  Model,
  Secret,
  SessionPage,
  SessionRecord,
  Snapshot,
  ThinkingLevel,
  Webhook,
  WebhookInput,
  WebhookSecret,
} from './apiTypes.ts';
import { request } from './apiRequest.ts';
import type { VoiceReceipt } from '../shared/speech.ts';

const base = '/api/ui';

const part = (id: string | number) => encodeURIComponent(String(id));
const voicePath = (id: string, utterance: string) =>
  `${base}/sessions/${part(id)}/voice/${part(utterance)}`;

// Lone surrogates need JSON bodies; browsers normalize dot-only URL segments.
const secretPath = (key: string) =>
  /\p{Surrogate}/u.test(key)
    ? `${base}/secrets/_`
    : key === '.' || key === '..'
      ? `${base}/secrets/_?key=${part(key)}`
      : `${base}/secrets/${part(key)}`;

export const api = {
  submitVoice: (id: string, utterance: string, message: string, signal: AbortSignal) =>
    request<VoiceReceipt>(
      voicePath(id, utterance),
      'PUT',
      { message },
      { signal, redirect: 'error' },
    ),
  voiceReceipt: (id: string, utterance: string, wait: boolean, signal: AbortSignal) =>
    request<VoiceReceipt>(`${voicePath(id, utterance)}${wait ? '?wait=1' : ''}`, 'GET', undefined, {
      signal,
      redirect: 'error',
    }),
  webhooks: () => request<{ webhooks: Array<Webhook> }>(`${base}/webhooks`),
  createWebhook: (value: WebhookInput) => request<WebhookSecret>(`${base}/webhooks`, 'POST', value),
  updateWebhook: (id: string, value: Partial<Omit<WebhookInput, 'agent_id'>>) =>
    request<{ webhook: Webhook }>(`${base}/webhooks/${part(id)}`, 'PATCH', value),
  rotateWebhook: (id: string) =>
    request<WebhookSecret>(`${base}/webhooks/${part(id)}/rotate`, 'POST'),
  deleteWebhook: (id: string) => request<void>(`${base}/webhooks/${part(id)}`, 'DELETE'),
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
      { signal },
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
  snapshot: (id: string, signal?: AbortSignal, before?: number) =>
    request<Snapshot>(
      `${base}/sessions/${part(id)}/snapshot?history_limit=50${before === undefined ? '' : `&before=${before}`}`,
      'GET',
      undefined,
      { signal },
    ),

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

  /** Cancel only a web message that is still queued in this conversation. */
  cancelQueued: (id: string, turnId: string) =>
    request<void>(`${base}/sessions/${part(id)}/queue/${part(turnId)}`, 'DELETE'),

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
   * Store a secret in the server’s native OS credential service.
   * @param key - Secret key.
   * @param value - Plaintext value sent only in the request body.
   * @param replace - Explicitly allow replacing an existing name; otherwise require a new name.
   * @returns Completion of the secret update.
   */
  putSecret: (key: string, value: string, replace = false) =>
    request<void>(
      secretPath(key),
      'PUT',
      /\p{Surrogate}/u.test(key) ? { exactKey: key, value } : { value },
      {
        headers: replace ? {} : { 'If-None-Match': '*' },
      },
    ),

  /**
   * Permanently delete a saved secret.
   * @param key - Secret key.
   * @returns Completion of the deletion.
   */
  deleteSecret: (key: string) =>
    request<void>(
      secretPath(key),
      'DELETE',
      /\p{Surrogate}/u.test(key) ? { exactKey: key } : undefined,
    ),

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

  if (sessionId) {
    url.searchParams.set('session_id', sessionId);
    url.searchParams.set('history_limit', '50');
  }

  return url.href;
}
