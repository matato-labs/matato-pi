import type { FastifyInstance } from 'fastify';

import type { Connection, Provider } from '../../channel/index.js';

import type { ApiServices } from './index.js';
import { ApiError, numericId } from './errors.js';
import { connectionBody, idParams } from './schema.js';

type Input = {
  provider: Provider;
  bot_token?: string;
  allowed_sender_ids: Array<string>;
  target_channel_id: string;
};

type Id = { id: string };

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
 * @param app - Fastify scope that receives the routes.
 * @param services - Channel and secret services used to manage connections.
 * @returns Nothing; routes are registered on the supplied scope.
 */
export function registerConnections(app: FastifyInstance, services: ApiServices): void {
  app.get('/api/ui/connections', async () => ({
    connections: services.channels
      .listConnections()
      .map((connection) => publicConnection(connection, services)),
  }));

  app.post<{ Body: Input }>(
    '/api/ui/connections',
    { schema: { body: connectionBody } },
    async (request, reply) => {
      const {
        provider,
        bot_token: token,
        allowed_sender_ids: senders,
        target_channel_id: target,
      } = request.body;

      const connection = await services.channels.saveIntegration(
        provider,
        token ?? '',
        senders,
        target,
      );

      return reply.code(201).send({ connection: publicConnection(connection, services) });
    },
  );

  app.patch<{ Params: Id; Body: Input }>(
    '/api/ui/connections/:id',
    { schema: { params: idParams, body: connectionBody } },
    async (request) => {
      const connection = required(services, request.params.id);

      if (connection.provider !== request.body.provider)
        throw new ApiError(409, 'Provider cannot be changed');

      return {
        connection: publicConnection(
          await services.channels.saveIntegration(
            connection.provider,
            request.body.bot_token ?? '',
            request.body.allowed_sender_ids,
            request.body.target_channel_id,
          ),
          services,
        ),
      };
    },
  );

  for (const action of ['connect', 'disconnect'] as const) {
    app.post<{ Params: Id }>(
      `/api/ui/connections/:id/${action}`,
      { schema: { params: idParams } },
      async (request, reply) => {
        await services.channels[action](required(services, request.params.id).id);

        return reply.code(204).send();
      },
    );
  }

  app.delete<{ Params: Id }>(
    '/api/ui/connections/:id',
    { schema: { params: idParams } },
    async (request, reply) => {
      const connection = required(services, request.params.id);

      await services.channels.disconnect(connection.id);
      services.channels.configureConnection({ id: connection.id, enabled: false });
      services.settings.deleteSecret(connection.secret_ref);

      return reply.code(204).send();
    },
  );
}
