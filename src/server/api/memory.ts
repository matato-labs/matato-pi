import type { FastifyInstance, FastifyRequest } from 'fastify';

import type { MemoryCaller } from '../../domain/memory/index.js';

import type { ApiServices } from './index.js';
import { sessionSource } from './bridgeContext.js';
import { ApiError } from './errors.js';
import { object } from './schema.js';

interface Search {
  query?: string;
  scope?: 'private' | 'global';
  limit?: string;
}

interface Create {
  text: string;
  scope?: 'private' | 'global';
}

type Id = { id: string };

type Revision = { revision: number };

type Update = Revision & { text: string };

const scope = { type: 'string', enum: ['private', 'global'] };
const content = { type: 'string', minLength: 1, maxLength: 2048 };
const revision = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const params = object({ id: { type: 'string', minLength: 1, maxLength: 128 } }, ['id']);

function caller(request: FastifyRequest, services: ApiServices): MemoryCaller {
  const context = sessionSource(request, services, true);

  if (!context.agent_id) throw new ApiError(403, 'invalid_session_context');

  return {
    agentId: context.agent_id,
    sessionId: context.session_id,
    generation: context.generation,
  };
}

/** Register memory operations inside the bridge-authenticated internal scope. */
export function registerMemory(app: FastifyInstance, services: ApiServices): void {
  const onRequest = async (request: FastifyRequest) => {
    caller(request, services);
  };

  app.get<{ Querystring: Search }>(
    '/api/internal/memories',
    {
      onRequest,
      schema: {
        querystring: object({
          query: { type: 'string', maxLength: 256 },
          scope,
          limit: { type: 'string', pattern: '^[0-9]+$' },
        }),
      },
    },
    async (request) =>
      services.memory.search(caller(request, services), {
        query: request.query.query,
        scope: request.query.scope,
        limit: request.query.limit === undefined ? undefined : Number(request.query.limit),
      }),
  );

  app.post<{ Body: Create }>(
    '/api/internal/memories',
    { onRequest, schema: { body: object({ text: content, scope }, ['text']) } },
    async (request, reply) =>
      reply
        .code(201)
        .send({ memory: services.memory.create(caller(request, services), request.body) }),
  );

  app.patch<{ Params: Id; Body: Update }>(
    '/api/internal/memories/:id',
    {
      onRequest,
      schema: { params, body: object({ text: content, revision }, ['text', 'revision']) },
    },
    async (request) => ({
      memory: services.memory.update(caller(request, services), {
        id: request.params.id,
        ...request.body,
      }),
    }),
  );

  app.delete<{ Params: Id; Body: Revision }>(
    '/api/internal/memories/:id',
    { onRequest, schema: { params, body: object({ revision }, ['revision']) } },
    async (request) =>
      services.memory.delete(caller(request, services), { id: request.params.id, ...request.body }),
  );
}
