import type { FastifyInstance } from 'fastify';

import type { ApiServices } from './index.js';
import { boolean, idParams, object, text } from './schema.js';

type Id = { id: string };

type CreateGroupBody = { name: string; agent_ids: Array<number> };

type SendGroupBody = {
  request_key: string;
  message: string;
  recipient_ids: Array<number>;
};

const agentIds = {
  type: 'array',
  items: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
  maxItems: 100,
};

/** Register durable group history, membership, and explicit-recipient message routes. */
export function registerGroups(app: FastifyInstance, { groups }: ApiServices): void {
  app.get('/api/ui/groups', async () => ({ groups: groups.list() }));

  app.post<{ Body: CreateGroupBody }>(
    '/api/ui/groups',
    {
      schema: {
        body: object({ name: { ...text, minLength: 1, maxLength: 120 }, agent_ids: agentIds }, [
          'name',
          'agent_ids',
        ]),
      },
    },
    async (request, reply) => reply.code(201).send({ group: groups.create(request.body) }),
  );

  app.get<{ Params: Id }>('/api/ui/groups/:id', { schema: { params: idParams } }, async (request) =>
    groups.get(request.params.id),
  );

  app.patch<{ Params: Id; Body: { archived: boolean } }>(
    '/api/ui/groups/:id',
    { schema: { params: idParams, body: object({ archived: boolean }, ['archived']) } },
    async (request) => ({ group: groups.archive(request.params.id, request.body.archived) }),
  );

  app.post<{ Params: Id; Body: SendGroupBody }>(
    '/api/ui/groups/:id/messages',
    {
      schema: {
        params: idParams,
        body: object(
          {
            request_key: { ...text, minLength: 1, maxLength: 200 },
            message: { ...text, minLength: 1, maxLength: 16000 },
            recipient_ids: agentIds,
          },
          ['request_key', 'message', 'recipient_ids'],
        ),
      },
    },
    async (request, reply) => reply.code(202).send(groups.send(request.params.id, request.body)),
  );
}
