import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import type { WebhookInput } from '../../domain/webhooks/index.ts';

import type { ApiServices } from './index.ts';
import { ApiError } from './errors.ts';
import { idParams, object, webhookFields } from './schema.ts';

/** Register management scoped to the active bot authenticated by the internal API. */
export function registerInternalWebhooks(
  app: FastifyInstance,
  services: ApiServices,
  agentId: (request: FastifyRequest) => number,
): void {
  const service = services.webhooks;
  const path = '/api/internal/webhooks';
  const options = {
    onRequest: async (request: FastifyRequest) => {
      agentId(request);
    },
    onSend: async (_request: FastifyRequest, reply: FastifyReply) => {
      reply.header('Cache-Control', 'no-store');
    },
  };
  const owned = (request: FastifyRequest, id: string) => {
    const owner = agentId(request);

    if (!service.list().some((webhook) => webhook.id === id && webhook.agent_id === owner))
      throw new ApiError(404, 'Webhook not found');
  };
  const endpoint = (id: string) => `/api/webhooks/${id}/events`;

  app.get(path, { ...options, schema: { querystring: object({}) } }, async (request) => {
    const owner = agentId(request);

    return {
      webhooks: service
        .list()
        .filter((webhook) => webhook.agent_id === owner)
        .map((webhook) => ({ ...webhook, event_path: endpoint(webhook.id) })),
    };
  });
  app.post<{ Body: WebhookInput }>(
    path,
    {
      ...options,
      schema: {
        body: object(webhookFields, ['name', 'instructions', 'enabled']),
        querystring: object({}),
      },
    },
    async (request, reply) => {
      const result = service.create(agentId(request), request.body);

      return reply.code(201).send({ ...result, event_path: endpoint(result.webhook.id) });
    },
  );
  app.patch<{ Params: { id: string }; Body: Partial<WebhookInput> }>(
    `${path}/:id`,
    {
      ...options,
      schema: { params: idParams, body: object(webhookFields), querystring: object({}) },
    },
    async (request) => {
      owned(request, request.params.id);

      return { webhook: service.update(request.params.id, request.body) };
    },
  );
  app.post<{ Params: { id: string } }>(
    `${path}/:id/rotate`,
    {
      ...options,
      schema: { params: idParams, body: object({}), querystring: object({}) },
    },
    async (request) => {
      owned(request, request.params.id);

      return { ...service.rotate(request.params.id), event_path: endpoint(request.params.id) };
    },
  );
  app.delete<{ Params: { id: string } }>(
    `${path}/:id`,
    {
      ...options,
      schema: { params: idParams, querystring: object({}) },
    },
    async (request, reply) => {
      owned(request, request.params.id);
      service.delete(request.params.id);

      return reply.code(204).send();
    },
  );
}
