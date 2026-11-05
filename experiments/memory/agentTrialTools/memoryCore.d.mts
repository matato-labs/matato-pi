export type MemoryScope = 'private' | 'global';

export interface MemoryConfig {
  owner: string;
  trial: string;
  backend: 'file' | 'fts' | 'vector';
  root: string;
}

export interface MemoryRecord {
  id: string;
  text: string;
  scope: MemoryScope;
  author: string;
  createdAt: string;
  updatedAt: string;
  score?: number;
}

export interface MemoryStore {
  write(input: { id: string; text: string; scope?: MemoryScope }): Promise<MemoryRecord>;
  search(input: { query: string }): Promise<Array<MemoryRecord>>;
  remove(input: { id: string }): { id: string; deleted: boolean; scope?: MemoryScope };
  close(): Promise<void>;
}

export declare const resultLimit: number;
export declare function configFromEnv(env?: NodeJS.ProcessEnv): MemoryConfig;
export declare function createMemoryStore(config: MemoryConfig): MemoryStore;
