import type { FastifyInstance, FastifyRequest } from 'fastify';

import type { JsonValue } from '../../domain/subscriptions/index.ts';

import type { ApiServices } from './index.ts';
import { boolean, object } from './schema.ts';
import { ApiError } from './errors.ts';

type SubscriptionInput = { scriptPath: string; config: JsonValue; enabled?: boolean };
type SubscriptionUpdate = Partial<SubscriptionInput>;

const fields = {
  scriptPath: { type: 'string', minLength: 1 },
  // Every value admitted by the JSON parser is a JSON value, including null and scalars.
  config: {},
  enabled: boolean,
};
const params = object(
  {
    id: {
      type: 'string',
      pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
    },
  },
  ['id'],
);
const querystring = object({});

/** Register subscriptions owned by the live bridge bot, without requiring an active turn. */
export function registerSubscriptions(
  app: FastifyInstance,
  services: ApiServices,
  owner: (request: FastifyRequest, services: ApiServices) => number,
): void {
  const onRequest = async (request: FastifyRequest) => {
    owner(request, services);
  };
  const url = '/api/internal/subscriptions';

  app.get(url, { onRequest, schema: { querystring } }, async (request) => ({
    subscriptions: services.subscriptions.list(owner(request, services)),
  }));

  app.get<{ Params: { id: string } }>(
    `${url}/:id`,
    { onRequest, schema: { params, querystring } },
    async (request) => {
      const subscription = services.subscriptions.get(owner(request, services), request.params.id);

      if (!subscription) throw new ApiError(404, 'Subscription not found');

      return { subscription };
    },
  );

  app.post<{ Body: SubscriptionInput }>(
    url,
    { onRequest, schema: { body: object(fields, ['scriptPath', 'config']), querystring } },
    async (request, reply) => {
      const subscription = await services.subscriptions.create(
        owner(request, services),
        request.body,
      );

      return reply.code(201).send({ subscription });
    },
  );

  app.patch<{ Params: { id: string }; Body: SubscriptionUpdate }>(
    `${url}/:id`,
    { onRequest, schema: { params, body: object(fields), querystring } },
    async (request) => ({
      subscription: await services.subscriptions.update(
        owner(request, services),
        request.params.id,
        request.body,
      ),
    }),
  );

  app.delete<{ Params: { id: string } }>(
    `${url}/:id`,
    { onRequest, schema: { params, querystring } },
    async (request, reply) => {
      await services.subscriptions.delete(owner(request, services), request.params.id);

      return reply.code(204).send();
    },
  );
}
