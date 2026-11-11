import type { FastifyInstance, FastifyRequest } from 'fastify';

import type { WebhookInput, WebhookEvent } from '../../domain/webhooks/index.ts';

import type { ApiServices } from './index.ts';
import { boolean, idParams, integer, object, text } from './schema.ts';

const fields = {
  name: { ...text, minLength: 1, maxLength: 120 },
  instructions: { ...text, minLength: 1, maxLength: 8000 },
  enabled: boolean,
};

function bearer(request: FastifyRequest): string | undefined {
  return request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i)?.[1];
}

/** Register private capability management and bounded, bearer-authenticated event ingress. */
export function registerWebhooks(app: FastifyInstance, services: ApiServices) {
  const service = services.webhooks;

  app.get('/api/ui/webhooks', async () => ({ webhooks: service.list() }));
  app.post<{ Body: WebhookInput & { agent_id: number } }>(
    '/api/ui/webhooks',
    {
      schema: {
        body: object(
          { ...fields, agent_id: { ...integer, minimum: 1, maximum: Number.MAX_SAFE_INTEGER } },
          ['agent_id', 'name', 'instructions', 'enabled'],
        ),
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .header('Cache-Control', 'no-store')
        .send(service.create(request.body.agent_id, request.body)),
  );
  app.patch<{ Params: { id: string }; Body: Partial<WebhookInput> }>(
    '/api/ui/webhooks/:id',
    { schema: { params: idParams, body: object(fields) } },
    async (request) => ({ webhook: service.update(request.params.id, request.body) }),
  );
  app.post<{ Params: { id: string } }>(
    '/api/ui/webhooks/:id/rotate',
    { schema: { params: idParams } },
    async (request, reply) =>
      reply.header('Cache-Control', 'no-store').send(service.rotate(request.params.id)),
  );
  app.delete<{ Params: { id: string } }>(
    '/api/ui/webhooks/:id',
    { schema: { params: idParams } },
    async (request, reply) => {
      service.delete(request.params.id);
      return reply.code(204).send();
    },
  );
  app.post<{ Params: { id: string }; Body: WebhookEvent }>(
    '/api/webhooks/:id/events',
    {
      bodyLimit: 32_768,
      schema: {
        params: idParams,
        body: object(
          {
            event_id: { ...text, minLength: 1, maxLength: 200, pattern: '^[A-Za-z0-9._:-]+$' },
            payload: {},
          },
          ['payload'],
        ),
      },
      onRequest: async (request) => service.authenticate(request.params.id, bearer(request)),
    },
    async (request, reply) =>
      reply
        .code(202)
        .header('Cache-Control', 'no-store')
        .send(service.receive(request.params.id, bearer(request), request.body)),
  );
}
