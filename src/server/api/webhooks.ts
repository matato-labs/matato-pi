import { httpOnly } from '../webSocketTransport.ts';
import type { HttpApp, HttpContext } from '../httpLifecycle.ts';
import { guard, validate } from './input.ts';

import type { WebhookInput, WebhookEvent } from '../../domain/webhooks/index.ts';

import type { ApiServices } from './index.ts';
import { idParams, integer, object, text, webhookFields as fields } from './schema.ts';

function bearer(request: HttpContext): string | undefined {
  return request.req.header('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i)?.[1];
}

/** Register private capability management and bounded, bearer-authenticated event ingress. */
export function registerWebhooks(app: HttpApp, services: ApiServices) {
  const service = services.webhooks;

  app.get('/api/ui/webhooks', httpOnly, (c) => c.json({ webhooks: service.list() }));
  app.post(
    '/api/ui/webhooks',
    validate<WebhookInput & { agent_id: number }>({
      body: object(
        { ...fields, agent_id: { ...integer, minimum: 1, maximum: Number.MAX_SAFE_INTEGER } },
        ['agent_id', 'name', 'instructions', 'enabled'],
      ),
    }),
    (c) => {
      c.header('Cache-Control', 'no-store');
      return c.json(service.create(c.req.valid('json').agent_id, c.req.valid('json')), 201);
    },
  );
  app.patch(
    '/api/ui/webhooks/:id',
    validate<Partial<WebhookInput>>({ params: idParams, body: object(fields) }),
    (c) => c.json({ webhook: service.update(c.req.param('id'), c.req.valid('json')) }),
  );
  app.post('/api/ui/webhooks/:id/rotate', validate({ params: idParams }), (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json(service.rotate(c.req.param('id')));
  });
  app.delete('/api/ui/webhooks/:id', validate({ params: idParams }), (c) => {
    service.delete(c.req.param('id'));
    return c.body(null, 204);
  });
  app.post(
    '/api/webhooks/:id/events',
    guard((c) => service.authenticate(c.req.param('id')!, bearer(c))),
    validate<WebhookEvent>(
      {
        params: idParams,
        body: object(
          {
            event_id: { ...text, minLength: 1, maxLength: 200, pattern: '^[A-Za-z0-9._:-]+$' },
            payload: {},
          },
          ['payload'],
        ),
      },
      { limit: 32_768 },
    ),
    (c) => {
      c.header('Cache-Control', 'no-store');
      return c.json(service.receive(c.req.param('id'), bearer(c), c.req.valid('json')), 202);
    },
  );
}
