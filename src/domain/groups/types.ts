import type { AgentsService } from '../agents/index.js';
import type { Sessions } from '../sessions/index.js';

export type Group = {
  id: string;
  name: string;
  archived_at: string | null;
  inserted_at: string;
  updated_at: string;
  members: Array<{ agent_id: number; name: string; archived_at: string | null }>;
};

export type GroupMessage = {
  id: string;
  group_id: string;
  sequence: number;
  role: 'user' | 'agent';
  agent_id: number | null;
  author_name: string;
  text: string;
  reply_to_id: string | null;
  inserted_at: string;
};

export type GroupJob = {
  id: string;
  message_id: string;
  agent_id: number;
  agent_name: string;
  turn_id: string | null;
  status: 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled' | 'uncertain';
  error: string | null;
};

export type GroupSnapshot = {
  group: Group;
  messages: Array<GroupMessage>;
  jobs: Array<GroupJob>;
};

export type GroupSend = {
  request_key: string;
  message: string;
  recipient_ids: Array<number>;
};

export type GroupRequest = GroupSend & { group_id: string; message_id: string };

export type StoredGroupJob = GroupJob & {
  group_id: string;
  position: number;
  session_id: string | null;
  prepared_input: string | null;
};

export type GroupsRepository = {
  transaction<T>(operation: () => T): T;
  list(): Array<Group>;
  get(id: string): Group | null;
  insert(group: Omit<Group, 'members'>, agentIds: Array<number>): void;
  archive(id: string, archivedAt: string | null, now: string): void;
  messages(id: string): Array<GroupMessage>;
  message(id: string): GroupMessage | null;
  context(id: string, messageId: string, limit: number): Array<GroupMessage>;
  insertMessage(message: Omit<GroupMessage, 'sequence'>): GroupMessage;
  request(groupId: string, key: string): GroupRequest | null;
  insertRequest(request: GroupRequest): void;
  jobs(id: string): Array<StoredGroupJob>;
  publicJobs(id: string): Array<GroupJob>;
  nextJob(id: string): StoredGroupJob | null;
  insertJob(job: Omit<StoredGroupJob, 'position'>): void;
  updateJob(
    id: string,
    changes: Partial<
      Pick<StoredGroupJob, 'status' | 'error' | 'turn_id' | 'session_id' | 'prepared_input'>
    >,
  ): void;
};

export type GroupsDependencies = {
  repository: GroupsRepository;
  agents: AgentsService;
  sessions: Sessions;
  onError: (error: Error) => void;
  now?: () => Date;
  scanIntervalMs?: number;
};
