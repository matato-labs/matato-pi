import { httpOnly } from '../webSocketTransport.ts';
import type { HttpApp } from '../httpLifecycle.ts';
import { validate } from './input.ts';

import type { Connection, Provider } from '../../channel/index.ts';

import type { ApiServices } from './index.ts';
import { ApiError, numericId } from './errors.ts';
import { connectionBody, idParams } from './schema.ts';

type Input = {
  provider: Provider;
  bot_token?: string;
  allowed_sender_ids: Array<string>;
};

function publicConnection(connection: Connection, services: ApiServices) {
  const {
    id,
    provider,
    state,
    allowed_sender_ids,
    allowed_destination_ids,
    agent_id,
    bot_id,
    epoch,
  } = connection;

  const credentials_configured =
    services.settings.secretsConfigured() &&
    services.settings.listSecrets().some((secret) => secret.key === connection.secret_ref);

  return {
    id,
    provider,
    state,
    allowed_sender_ids,
    allowed_destination_ids,
    agent_id,
    bot_id,
    epoch,
    credentials_configured,
    last_error: connection.last_error ? 'Connection needs attention' : null,
  };
}

function required(services: ApiServices, value: string): Connection {
  const connection = services.channels.status(numericId(value, 'Connection'));

  if (!connection) throw new ApiError(404, 'Connection not found');

  return connection;
}

/**
 * Register connection management routes with credential-free public responses.
 * @param app - Hono application that receives the routes.
 * @param services - Channel and secret services used to manage connections.
 * @returns Nothing; routes are registered on the supplied scope.
 */
export function registerConnections(app: HttpApp, services: ApiServices): void {
  app.get('/api/ui/connections', httpOnly, (c) =>
    c.json({
      connections: services.channels
        .listConnections()
        .map((connection) => publicConnection(connection, services)),
    }),
  );

  app.post('/api/ui/connections', validate<Input>({ body: connectionBody }), async (c) => {
    const { provider, bot_token: token, allowed_sender_ids: senders } = c.req.valid('json');
    const connection = await services.channels.saveIntegration(provider, token ?? '', senders);

    return c.json({ connection: publicConnection(connection, services) }, 201);
  });

  app.patch(
    '/api/ui/connections/:id',
    validate<Input>({ params: idParams, body: connectionBody }),
    async (c) => {
      const connection = required(services, c.req.param('id'));

      if (connection.provider !== c.req.valid('json').provider)
        throw new ApiError(409, 'Provider cannot be changed');

      return c.json({
        connection: publicConnection(
          await services.channels.saveIntegration(
            connection.provider,
            c.req.valid('json').bot_token ?? '',
            c.req.valid('json').allowed_sender_ids,
          ),
          services,
        ),
      });
    },
  );

  for (const action of ['connect', 'disconnect'] as const) {
    app.post(`/api/ui/connections/:id/${action}`, validate({ params: idParams }), async (c) => {
      await services.channels[action](required(services, c.req.param('id')).id);

      return c.body(null, 204);
    });
  }

  app.delete('/api/ui/connections/:id', validate({ params: idParams }), async (c) => {
    const connection = required(services, c.req.param('id'));

    await services.channels.disconnect(connection.id);
    services.channels.configureConnection({ id: connection.id, enabled: false });
    services.settings.deleteSecret(connection.secret_ref);

    return c.body(null, 204);
  });
}
