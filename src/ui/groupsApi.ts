import { request } from './api.js';

export interface GroupMember {
  agent_id: number;
  name: string;
  archived_at: string | null;
}

export interface Group {
  id: string;
  name: string;
  archived_at: string | null;
  inserted_at: string;
  updated_at: string;
  members: Array<GroupMember>;
}

export interface GroupMessage {
  id: string;
  group_id: string;
  sequence: number;
  role: 'user' | 'agent';
  agent_id: number | null;
  author_name: string;
  text: string;
  reply_to_id: string | null;
  inserted_at: string;
}

export interface GroupJob {
  id: string;
  message_id: string;
  agent_id: number;
  agent_name: string;
  turn_id: string | null;
  status: 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled' | 'uncertain';
  error: string | null;
}

export interface GroupSnapshot {
  group: Group;
  messages: Array<GroupMessage>;
  jobs: Array<GroupJob>;
}

export interface GroupSend {
  request_key: string;
  message: string;
  recipient_ids: Array<number>;
}

const path = (id: string) => `/api/ui/groups/${encodeURIComponent(id)}`;

export const groupsApi = {
  list: (signal?: AbortSignal) =>
    request<{ groups: Array<Group> }>('/api/ui/groups', 'GET', undefined, signal),

  create: (name: string, agentIds: Array<number>) =>
    request<{ group: Group }>('/api/ui/groups', 'POST', { name, agent_ids: agentIds }),

  snapshot: (id: string, signal?: AbortSignal) =>
    request<GroupSnapshot>(path(id), 'GET', undefined, signal),

  archive: (id: string, archived: boolean) =>
    request<{ group: Group }>(path(id), 'PATCH', { archived }),

  send: (id: string, value: GroupSend) =>
    request<{ message_id: string }>(`${path(id)}/messages`, 'POST', value),
};
