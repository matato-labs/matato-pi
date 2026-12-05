import type { HttpApp, HttpContext } from '../httpLifecycle.ts';
import { guard, noStore, validate } from './input.ts';

import type { WebhookInput } from '../../domain/webhooks/index.ts';

import type { ApiServices } from './index.ts';
import { ApiError } from './errors.ts';
import { idParams, object, webhookFields } from './schema.ts';

/** Register management scoped to the active bot authenticated by the internal API. */
export function registerInternalWebhooks(
  app: HttpApp,
  services: ApiServices,
  agentId: (request: HttpContext) => number,
): void {
  const service = services.webhooks;
  const path = '/api/internal/webhooks';
  const authorize = guard(agentId);
  const owned = (request: HttpContext, id: string) => {
    const owner = agentId(request);

    if (!service.list().some((webhook) => webhook.id === id && webhook.agent_id === owner))
      throw new ApiError(404, 'Webhook not found');
  };
  const endpoint = (id: string) => `/api/webhooks/${id}/events`;

  app.get(path, noStore, authorize, validate({ query: object({}) }), (c) => {
    const owner = agentId(c);

    return c.json({
      webhooks: service
        .list()
        .filter((webhook) => webhook.agent_id === owner)
        .map((webhook) => ({ ...webhook, event_path: endpoint(webhook.id) })),
    });
  });
  app.post(
    path,
    noStore,
    authorize,
    validate<WebhookInput>({
      body: object(webhookFields, ['name', 'instructions', 'enabled']),
      query: object({}),
    }),
    (c) => {
      const result = service.create(agentId(c), c.req.valid('json'));

      return c.json({ ...result, event_path: endpoint(result.webhook.id) }, 201);
    },
  );
  app.patch(
    `${path}/:id`,
    noStore,
    authorize,
    validate<Partial<WebhookInput>>({
      params: idParams,
      body: object(webhookFields),
      query: object({}),
    }),
    (c) => {
      owned(c, c.req.param('id'));

      return c.json({ webhook: service.update(c.req.param('id'), c.req.valid('json')) });
    },
  );
  app.post(
    `${path}/:id/rotate`,
    noStore,
    authorize,
    validate({ params: idParams, body: object({}), query: object({}) }),
    (c) => {
      owned(c, c.req.param('id'));

      return c.json({
        ...service.rotate(c.req.param('id')),
        event_path: endpoint(c.req.param('id')),
      });
    },
  );
  app.delete(
    `${path}/:id`,
    noStore,
    authorize,
    validate({ params: idParams, query: object({}) }),
    (c) => {
      owned(c, c.req.param('id'));
      service.delete(c.req.param('id'));

      return c.body(null, 204);
    },
  );
}
