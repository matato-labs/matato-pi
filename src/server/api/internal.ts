import type { FastifyInstance, FastifyRequest } from 'fastify';

import type { Destination, SessionContext } from '../../channel/index.ts';
import type { AgentInput } from '../../domain/agents/index.ts';
import { textLength } from '../../domain/settings/index.ts';
import type { MessageStatusParams, SendMessageParams } from '../../domain/botMessages/index.ts';
import type { BridgeScope } from '../security.ts';

import type { ApiServices } from './index.ts';
import { registerInternalWebhooks } from './internalWebhooks.ts';
import { ApiError, numericId } from './errors.ts';
import { actionBody, agentBody, botBody, idParams, object, sendBody, text } from './schema.ts';

type Action = {
  action: string;
  text?: string;
  request_key?: string;
  member_id?: string;
  role_id?: string;
  query?: string;
  limit?: number;
  before?: string;
  external_message_key?: string;
  name?: string;
};

function scope(request: FastifyRequest, services: ApiServices): BridgeScope {
  const credential = services.bridge.scope(request.headers.authorization);

  if (!credential) throw new ApiError(401, 'unauthorized');

  return credential;
}

function peer(credential: BridgeScope, services: ApiServices, message: string): void {
  try {
    const context = services.sessions.peerContext(credential.sessionId);

    if (context.generation !== credential.generation || context.agent_id !== credential.agentId)
      throw new Error('stale');
  } catch {
    throw new ApiError(403, message);
  }
}

function source(request: FastifyRequest, services: ApiServices, bot: boolean): SessionContext {
  const credential = scope(request, services);
  const message = bot
    ? 'Source session does not match bridge credential'
    : 'invalid_session_context';

  if (!credential.sessionId || request.headers['x-matato-pi-session'] !== credential.sessionId)
    throw new ApiError(403, message);

  peer(credential, services, message);

  return {
    session_id: credential.sessionId,
    agent_id: credential.agentId,
    generation: credential.generation,
  };
}

function caller(request: FastifyRequest, services: ApiServices): string {
  const credential = scope(request, services);

  if (credential.sessionId) peer(credential, services, 'invalid_session_context');

  return credential.caller;
}

function deliveryId(value: string): number {
  const id = Number(value);

  if (!/^\d+$/.test(value) || !Number.isSafeInteger(id) || id < 1)
    throw new ApiError(422, 'delivery_not_found');

  return id;
}

function validSend(body: { destination: Destination; text: string; request_key: string }): void {
  const fields = [
    body.request_key,
    body.destination.channel_key,
    body.destination.thread_key ?? '',
    body.destination.guild_key ?? '',
  ];

  if (
    fields.some((value) => Buffer.byteLength(value) > 200) ||
    Buffer.byteLength(body.text) > 16000 ||
    !body.text.trim()
  )
    throw new ApiError(422, 'invalid_message');
}

function validAction(action: Action): void {
  if (
    Object.entries(action).some(
      ([key, value]) =>
        typeof value === 'string' &&
        Buffer.byteLength(value) > (key === 'request_key' ? 200 : 16000),
    )
  )
    throw new ApiError(422, 'unsupported_action_or_options');
}

/**
 * Register bridge-authenticated internal message, channel action, bot, and secret routes.
 * @param app - Fastify scope that receives an encapsulated authenticated scope.
 * @param services - Bridge, session, channel, and bot services used by the routes.
 * @returns A promise that resolves after internal route registration is requested.
 * @throws {Error} If Fastify cannot register the internal scope or its routes.
 */
export async function registerInternal(app: FastifyInstance, services: ApiServices): Promise<void> {
  await app.register(async (internal) => {
    internal.addHook('onRequest', async (request) => {
      scope(request, services);
    });

    registerMessages(internal, services);
    registerActions(internal, services);
    registerBots(internal, services);
    registerBotDeletion(internal, services);
    registerSecrets(internal, services);
    registerInternalWebhooks(internal, services, (request) => {
      const context = source(request, services, true);

      if (context.agent_id === null) throw new ApiError(403, 'Bot profile required');

      services.agents.requireActive(context.agent_id);

      return context.agent_id;
    });
  });
}

function registerSecrets(app: FastifyInstance, services: ApiServices): void {
  app.post<{ Body: { key: string } }>(
    '/api/internal/secrets/get',
    {
      onRequest: async (request) => {
        const context = source(request, services, true);

        if (context.agent_id === null) throw new ApiError(403, 'Bot profile required');

        services.agents.requireActive(context.agent_id);
      },
      onSend: async (_request, reply, payload) => {
        reply.header('Cache-Control', 'no-store');

        return payload;
      },
      schema: {
        body: object(
          {
            key: {
              type: 'string',
              minLength: 1,
            },
          },
          ['key'],
        ),
        querystring: object({}),
      },
    },
    async (request) => {
      const context = source(request, services, true);

      if (context.agent_id === null) throw new ApiError(403, 'Bot profile required');

      services.agents.requireActive(context.agent_id);

      // shortcut: Any active bot can read all named secrets until per-bot grants are needed.
      const { key } = request.body;

      if (textLength(key) > 255) throw new ApiError(422, 'Invalid secret key');

      return { key, value: services.settings.fetchSecret(key) };
    },
  );
}

function registerMessages(app: FastifyInstance, services: ApiServices): void {
  app.get(
    '/api/internal/message-destinations',
    { schema: { querystring: object({}) } },
    async (request) => {
      caller(request, services);

      return { destinations: await services.channels.messageDestinations() };
    },
  );

  app.post<{ Body: { destination: Destination; text: string; request_key: string } }>(
    '/api/internal/message-send',
    { schema: { body: sendBody } },
    async (request) => {
      const owner = caller(request, services);

      validSend(request.body);

      const { destination, text: message, request_key } = request.body;
      const { id, state } = await services.channels.sendMessage(
        owner,
        request_key,
        destination,
        message,
      );

      return { id, state };
    },
  );

  app.get<{ Querystring: { id: string } }>(
    '/api/internal/message-status',
    { schema: { querystring: object({ id: text }, ['id']) } },
    async (request) => {
      const { id, state } = services.channels.messageStatus(
        caller(request, services),
        deliveryId(request.query.id),
      );

      return { id, state };
    },
  );
}

async function channelDeliveryStatus(
  services: ApiServices,
  context: SessionContext,
  value: string,
) {
  const id = deliveryId(value);

  try {
    return await services.channels.channelStatus(context, id);
  } catch {
    throw new ApiError(422, 'delivery_not_found');
  }
}

function registerActions(app: FastifyInstance, services: ApiServices): void {
  const onRequest = async (request: FastifyRequest) => {
    source(request, services, false);
  };

  app.get<{ Querystring: { id?: string } }>(
    '/api/internal/channel-status',
    { onRequest, schema: { querystring: object({ id: text }) } },
    async (request) => {
      const context = source(request, services, false);

      if (request.query.id !== undefined)
        return channelDeliveryStatus(services, context, request.query.id);

      return services.channels.channelStatus(context);
    },
  );

  app.post<{ Body: Action }>(
    '/api/internal/channel-actions',
    { onRequest, schema: { body: actionBody } },
    async (request) => {
      validAction(request.body);

      return services.channels.performAction(source(request, services, false), request.body);
    },
  );
}

function registerBotDeletion(app: FastifyInstance, services: ApiServices): void {
  app.delete<{ Params: { id: string } }>(
    '/api/internal/agents/:id',
    {
      onRequest: async (request) => {
        source(request, services, true);
      },
      schema: { params: idParams },
    },
    async (request, reply) => {
      const context = source(request, services, true);
      const id =
        request.params.id === 'self' ? context.agent_id : numericId(request.params.id, 'Agent');

      if (id === null) throw new ApiError(403, 'Bot profile required');

      await services.deleteAgent(id);

      return reply.code(204).send();
    },
  );
}

function registerBots(app: FastifyInstance, services: ApiServices): void {
  const onRequest = async (request: FastifyRequest) => {
    source(request, services, true);
  };

  app.get('/api/internal/agents', { onRequest }, async (request) =>
    services.botMessages.listBots(source(request, services, true).session_id),
  );

  app.post<{ Body: AgentInput }>(
    '/api/internal/agents',
    { onRequest, schema: { body: agentBody } },
    async (request, reply) => {
      source(request, services, true);

      const { id, name, model, thinking_level, bot_group_id, is_main } = services.agents.create(
        request.body,
      );

      return reply
        .code(201)
        .send({ agent: { id, name, model, thinking_level, bot_group_id, is_main } });
    },
  );

  app.patch<{ Params: { id: string }; Body: AgentInput }>(
    '/api/internal/agents/:id',
    { onRequest, schema: { params: idParams, body: agentBody } },
    async (request) => {
      const context = source(request, services, true);
      const target =
        request.params.id === 'self' ? context.agent_id : numericId(request.params.id, 'Agent');

      if (target === null) throw new ApiError(403, 'Bot profile required');

      services.agents.requireActive(target);

      const { id, name, model, thinking_level, bot_group_id, is_main } = services.agents.update(
        target,
        request.body,
      );

      return { agent: { id, name, model, thinking_level, bot_group_id, is_main } };
    },
  );

  app.get('/api/internal/threads', { onRequest }, async (request) =>
    services.botMessages.listThreads(source(request, services, true).session_id),
  );

  app.get<{ Querystring: MessageStatusParams }>(
    '/api/internal/bot-messages',
    { onRequest, schema: { querystring: object({ id: text, wait_ms: text }) } },
    async (request) =>
      services.botMessages.messageStatus(source(request, services, true).session_id, request.query),
  );

  app.post<{ Body: SendMessageParams }>(
    '/api/internal/bot-messages',
    { onRequest, schema: { body: botBody } },
    async (request) =>
      services.botMessages.sendMessage(source(request, services, true).session_id, request.body),
  );
}
