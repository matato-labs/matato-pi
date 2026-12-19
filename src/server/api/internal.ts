import { httpOnly } from '../webSocketTransport.ts';
import type { HttpApp, HttpContext } from '../httpLifecycle.ts';
import { guard, noStore, validate } from './input.ts';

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

function scope(request: HttpContext, services: ApiServices): BridgeScope {
  const credential = services.bridge.scope(request.req.header('authorization'));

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

export function source(request: HttpContext, services: ApiServices, bot: boolean): SessionContext {
  const credential = scope(request, services);
  const message = bot
    ? 'Source session does not match bridge credential'
    : 'invalid_session_context';

  if (!credential.sessionId || request.req.header('x-matato-pi-session') !== credential.sessionId)
    throw new ApiError(403, message);

  peer(credential, services, message);

  return {
    session_id: credential.sessionId,
    agent_id: credential.agentId,
    generation: credential.generation,
  };
}

function caller(request: HttpContext, services: ApiServices): string {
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
 * @param app - Hono application that receives the authenticated routes.
 * @param services - Bridge, session, channel, and bot services used by the routes.
 */
export function registerInternal(app: HttpApp, services: ApiServices): void {
  registerMessages(app, services);
  registerActions(app, services);
  registerBots(app, services);
  registerBotDeletion(app, services);
  registerSecrets(app, services);
  registerInternalWebhooks(app, services, (request) => {
    const context = source(request, services, true);

    if (context.agent_id === null) throw new ApiError(403, 'Bot profile required');

    services.agents.requireActive(context.agent_id);

    return context.agent_id;
  });
}

function registerSecrets(app: HttpApp, services: ApiServices): void {
  app.post(
    '/api/internal/secrets/get',
    noStore,
    guard((c) => {
      const context = source(c, services, true);

      if (context.agent_id === null) throw new ApiError(403, 'Bot profile required');

      services.agents.requireActive(context.agent_id);
    }),
    validate<{ key: string }>({
      body: object(
        {
          key: {
            type: 'string',
            minLength: 1,
          },
        },
        ['key'],
      ),
      query: object({}),
    }),
    (c) => {
      const context = source(c, services, true);

      if (context.agent_id === null) throw new ApiError(403, 'Bot profile required');

      services.agents.requireActive(context.agent_id);

      // shortcut: Any active bot can read all named secrets until per-bot grants are needed.
      const { key } = c.req.valid('json');

      if (textLength(key) > 255) throw new ApiError(422, 'Invalid secret key');

      return c.json({ key, value: services.settings.fetchSecret(key) });
    },
  );
}

function registerMessages(app: HttpApp, services: ApiServices): void {
  app.get(
    '/api/internal/message-destinations',
    guard((c) => scope(c, services)),
    validate({ query: object({}) }),
    async (c) => {
      caller(c, services);

      return c.json({ destinations: await services.channels.messageDestinations() });
    },
  );

  app.post(
    '/api/internal/message-send',
    guard((c) => scope(c, services)),
    validate<{ destination: Destination; text: string; request_key: string }>({ body: sendBody }),
    async (c) => {
      const owner = caller(c, services);

      validSend(c.req.valid('json'));

      const { destination, text: message, request_key } = c.req.valid('json');
      const { id, state } = await services.channels.sendMessage(
        owner,
        request_key,
        destination,
        message,
      );

      return c.json({ id, state });
    },
  );

  app.get(
    '/api/internal/message-status',
    guard((c) => scope(c, services)),
    validate<never, { id: string }>({ query: object({ id: text }, ['id']) }),
    (c) => {
      const { id, state } = services.channels.messageStatus(
        caller(c, services),
        deliveryId(c.req.valid('query').id),
      );

      return c.json({ id, state });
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

function registerActions(app: HttpApp, services: ApiServices): void {
  const authorize = guard((c) => source(c, services, false));

  app.get(
    '/api/internal/channel-status',
    authorize,
    validate<never, { id?: string }>({ query: object({ id: text }) }),
    async (c) => {
      const context = source(c, services, false);

      const { id } = c.req.valid('query');
      if (id !== undefined) return c.json(await channelDeliveryStatus(services, context, id));

      return c.json(await services.channels.channelStatus(context));
    },
  );

  app.post(
    '/api/internal/channel-actions',
    authorize,
    validate<Action>({ body: actionBody }),
    async (c) => {
      validAction(c.req.valid('json'));

      return c.json(
        await services.channels.performAction(source(c, services, false), c.req.valid('json')),
      );
    },
  );
}

function registerBotDeletion(app: HttpApp, services: ApiServices): void {
  app.delete(
    '/api/internal/agents/:id',
    guard((c) => {
      source(c, services, true);
    }),
    validate({ params: idParams }),
    async (c) => {
      const context = source(c, services, true);
      const id =
        c.req.param('id') === 'self' ? context.agent_id : numericId(c.req.param('id'), 'Agent');

      if (id === null) throw new ApiError(403, 'Bot profile required');

      await services.deleteAgent(id);

      return c.body(null, 204);
    },
  );
}

function registerBots(app: HttpApp, services: ApiServices): void {
  const authorize = guard((c) => source(c, services, true));

  app.get('/api/internal/agents', authorize, httpOnly, async (c) =>
    c.json(await services.botMessages.listBots(source(c, services, true).session_id)),
  );

  app.post('/api/internal/agents', authorize, validate<AgentInput>({ body: agentBody }), (c) => {
    source(c, services, true);

    const { id, name, role, model, thinking_level, bot_group_id, is_main } = services.agents.create(
      c.req.valid('json'),
    );

    return c.json({ agent: { id, name, role, model, thinking_level, bot_group_id, is_main } }, 201);
  });

  app.patch(
    '/api/internal/agents/:id',
    authorize,
    validate<AgentInput>({ params: idParams, body: agentBody }),
    (c) => {
      const context = source(c, services, true);
      const target =
        c.req.param('id') === 'self' ? context.agent_id : numericId(c.req.param('id'), 'Agent');

      if (target === null) throw new ApiError(403, 'Bot profile required');

      services.agents.requireActive(target);

      const { id, name, role, model, thinking_level, bot_group_id, is_main } =
        services.agents.update(target, c.req.valid('json'));

      return c.json({ agent: { id, name, role, model, thinking_level, bot_group_id, is_main } });
    },
  );

  app.get('/api/internal/threads', authorize, httpOnly, async (c) =>
    c.json(await services.botMessages.listThreads(source(c, services, true).session_id)),
  );

  app.get(
    '/api/internal/bot-messages',
    authorize,
    validate<never, MessageStatusParams>({ query: object({ id: text, wait_ms: text }) }),
    async (c) =>
      c.json(
        await services.botMessages.messageStatus(
          source(c, services, true).session_id,
          c.req.valid('query'),
        ),
      ),
  );

  app.post(
    '/api/internal/bot-messages',
    authorize,
    validate<SendMessageParams>({ body: botBody }),
    async (c) =>
      c.json(
        await services.botMessages.sendMessage(
          source(c, services, true).session_id,
          c.req.valid('json'),
        ),
      ),
  );
}
