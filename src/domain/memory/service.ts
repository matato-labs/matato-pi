import { randomUUID } from 'node:crypto';

import type {
  MemoryCaller,
  MemoryMutation,
  MemoryRepository,
  MemoryScope,
  MemorySearch,
  MemoryService,
  MemorySessionsPort,
} from './types.js';

export class MemoryError extends Error {
  constructor(
    public readonly code:
      | 'invalid'
      | 'not_found'
      | 'revision_conflict'
      | 'duplicate'
      | 'global_permission'
      | 'foreign_global_author',
    public readonly status: 400 | 404 | 409 | 403,
    message: string,
  ) {
    super(message);
    this.name = 'MemoryError';
  }
}

function validateText(value: string, maxBytes: number, required: boolean): void {
  if (
    typeof value !== 'string' ||
    value.includes('\0') ||
    /[\uD800-\uDFFF]/u.test(value) ||
    Buffer.byteLength(value, 'utf8') > maxBytes ||
    (required && !value.trim())
  ) {
    throw new MemoryError(
      'invalid',
      400,
      `Text must contain valid content within ${maxBytes} UTF-8 bytes`,
    );
  }
}

function validateScope(scope?: MemoryScope): void {
  if (scope !== undefined && scope !== 'private' && scope !== 'global') {
    throw new MemoryError('invalid', 400, 'Scope must be private or global');
  }
}

function validateMutation({ id, revision }: MemoryMutation): void {
  if (typeof id !== 'string' || !id || !Number.isSafeInteger(revision) || revision < 1) {
    throw new MemoryError('invalid', 400, 'ID and positive integer revision are required');
  }
}

function validateSearch(params: MemorySearch): MemorySearch & { limit: number } {
  validateScope(params.scope);
  if (params.query !== undefined) validateText(params.query, 256, false);
  const limit = params.limit === undefined ? 5 : params.limit;

  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10) {
    throw new MemoryError('invalid', 400, 'Limit must be an integer from 1 to 10');
  }

  return { ...params, limit };
}

export function createMemoryService({
  repository,
  sessions,
}: {
  repository: MemoryRepository;
  sessions: MemorySessionsPort;
}): MemoryService {
  const requireGlobalPermission = (caller: MemoryCaller) => {
    if (!sessions.canWriteGlobalMemory(caller)) {
      throw new MemoryError('global_permission', 403, 'Global memory permission is required');
    }
  };

  const currentForMutation = (caller: MemoryCaller, params: MemoryMutation) => {
    const memory = repository.getVisible(caller.agentId, params.id);

    if (!memory) throw new MemoryError('not_found', 404, 'Memory not found');
    if (memory.scope === 'global') {
      if (memory.agent_id !== caller.agentId) {
        throw new MemoryError(
          'foreign_global_author',
          403,
          'Only the global memory author can change it',
        );
      }
      requireGlobalPermission(caller);
    }
    if (memory.revision !== params.revision) {
      throw new MemoryError('revision_conflict', 409, 'Memory revision has changed');
    }

    return memory;
  };

  return {
    search: (caller, params = {}) => repository.search(caller.agentId, validateSearch(params)),

    create(caller, { text, scope = 'private' }) {
      validateText(text, 2048, true);
      validateScope(scope);
      if (scope === 'global') requireGlobalPermission(caller);
      return repository.transaction(() => {
        if (repository.findIdentical(caller.agentId, scope, text)) {
          throw new MemoryError('duplicate', 409, 'Identical memory already exists');
        }
        const timestamp = new Date().toISOString();

        return repository.insert({
          id: randomUUID(),
          agent_id: caller.agentId,
          source_session_id: caller.sessionId,
          scope,
          text,
          revision: 1,
          inserted_at: timestamp,
          updated_at: timestamp,
        });
      });
    },

    update(caller, params) {
      validateMutation(params);
      validateText(params.text, 2048, true);

      return repository.transaction(() => {
        currentForMutation(caller, params);
        const memory = repository.update(caller.agentId, {
          id: params.id,
          revision: params.revision,
          text: params.text,
          updated_at: new Date().toISOString(),
        });

        if (!memory) throw new MemoryError('revision_conflict', 409, 'Memory revision has changed');

        return memory;
      });
    },

    delete(caller, params) {
      validateMutation(params);

      return repository.transaction(() => {
        currentForMutation(caller, params);
        if (!repository.delete(caller.agentId, params.id, params.revision)) {
          throw new MemoryError('revision_conflict', 409, 'Memory revision has changed');
        }

        return { id: params.id, deleted: true, revision: params.revision };
      });
    },
  };
}
