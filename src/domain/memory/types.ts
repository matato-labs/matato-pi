export type MemoryScope = 'private' | 'global';

export type MemoryCaller = {
  agentId: number;
  sessionId: string;
  generation: string;
};

export type MemoryRecord = {
  id: string;
  agent_id: number;
  source_session_id: string;
  scope: MemoryScope;
  text: string;
  revision: number;
  inserted_at: string;
  updated_at: string;
};

export type MemorySearch = { query?: string; scope?: MemoryScope; limit?: number };

export type MemorySearchResult = {
  memories: Array<MemoryRecord>;
  total: number;
  matched: number;
  fallback: boolean;
};

export interface MemorySessionsPort {
  canWriteGlobalMemory(caller: MemoryCaller): boolean;
}

export interface MemoryRepository {
  search(agentId: number, params: MemorySearch & { limit: number }): MemorySearchResult;
  getVisible(agentId: number, id: string): MemoryRecord | null;
  findIdentical(agentId: number, scope: MemoryScope, text: string): MemoryRecord | null;
  insert(memory: MemoryRecord): MemoryRecord;
  update(
    agentId: number,
    attributes: Pick<MemoryRecord, 'id' | 'revision' | 'text' | 'updated_at'>,
  ): MemoryRecord | null;
  delete(agentId: number, id: string, revision: number): boolean;
  transaction<T>(operation: () => T): T;
}

export type MemoryMutation = { id: string; revision: number };

export interface MemoryService {
  search(caller: MemoryCaller, params?: MemorySearch): MemorySearchResult;
  create(caller: MemoryCaller, params: { text: string; scope?: MemoryScope }): MemoryRecord;
  update(caller: MemoryCaller, params: MemoryMutation & { text: string }): MemoryRecord;
  delete(
    caller: MemoryCaller,
    params: MemoryMutation,
  ): { id: string; deleted: true; revision: number };
}
