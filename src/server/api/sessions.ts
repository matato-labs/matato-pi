import type { FastifyInstance } from 'fastify';

import type {
  DialogResponse,
  RpcCommand,
  SessionFilters,
  TurnInput,
} from '../../domain/sessions/index.ts';
import { thinkingLevels } from '../../domain/settings/index.ts';
import type { AttachmentUpload } from '../../shared/attachments.ts';
import { attachedTurn } from '../attachments.ts';

import type { ApiServices } from './index.ts';
import { ApiError } from './errors.ts';
import { sessionMetadata } from './sessionMetadata.ts';
import { commandBody, idParams, nullableText, object, responseBody, text } from './schema.ts';
import type { Snapshots } from './events.ts';
import type { HistoryQuery } from './sessionHistory.ts';

type Id = { id: string };

type Metadata = { name?: string | null; pinned_at?: string | null; archived_at?: string | null };

type ListQuery = { agent_id?: string; search?: string; archived?: 'true' | 'false'; page?: string };

type PromptCommand = Extract<RpcCommand, { type: 'prompt' | 'steer' | 'follow_up' }> & {
  attachments?: Array<AttachmentUpload>;
};

type Command =
  | PromptCommand
  | Extract<RpcCommand, { type: 'set_model' | 'set_thinking_level' | 'abort' }>;

function required(services: ApiServices, id: string) {
  const session = services.sessions.get(id);

  if (!session) throw new ApiError(404, 'Session not found');

  return session;
}

function filters(query: ListQuery): SessionFilters {
  const agentId = query.agent_id ? Number(query.agent_id) : null;

  if (agentId !== null && (!/^\d+$/.test(query.agent_id!) || !Number.isSafeInteger(agentId)))
    throw new ApiError(422, 'Invalid agent');

  return {
    ...(agentId === null ? {} : { agentId }),
    search: query.search ?? '',
    archived: query.archived === 'true',
  };
}

function pageNumber(value = '1'): number {
  const page = Number(value);

  if (!/^\d+$/.test(value) || !Number.isSafeInteger(page) || page < 1)
    throw new ApiError(422, 'Invalid page');

  return page;
}

function sessionCount(services: ApiServices, selection: SessionFilters): number {
  let total = 0;

  for (;;) {
    const count = services.sessions.list({ ...selection, limit: 100, offset: total }).length;
    total += count;

    if (count < 100) return total;
  }
}

/**
 * Register session listing, lifecycle, metadata, command, snapshot, and model routes.
 * @param app - Fastify scope that receives the routes.
 * @param services - Session services used by the route handlers.
 * @param snapshots - Shared snapshot lookup with cached display hints.
 * @returns Nothing; routes are registered on the supplied scope.
 */
export function registerSessions(
  app: FastifyInstance,
  services: ApiServices,
  snapshots: Snapshots,
): void {
  app.post('/api/sessions', async () => {
    throw new ApiError(422, 'Sessions belong to bots. Create a bot to start a conversation.');
  });

  app.get<{ Querystring: ListQuery }>(
    '/api/ui/sessions',
    {
      schema: {
        querystring: object({
          agent_id: text,
          search: text,
          archived: { enum: ['true', 'false'] },
          page: text,
        }),
      },
    },
    async (request) => {
      const page = pageNumber(request.query.page);
      const selection = filters(request.query);
      const total = sessionCount(services, selection);

      return {
        sessions: services.sessions
          .list({ ...selection, limit: 50, offset: (page - 1) * 50 })
          .map(sessionMetadata),
        total,
        page,
        page_size: 50,
      };
    },
  );

  app.post<{ Body: { agent_id: number } }>(
    '/api/ui/sessions',
    { schema: { body: object({ agent_id: { type: 'integer', minimum: 1 } }, ['agent_id']) } },
    async (request, reply) => {
      const session = await services.sessions.createForAgent(request.body.agent_id, {
        start: false,
      });

      return reply.code(200).send({ session: sessionMetadata(session) });
    },
  );

  registerMetadata(app, services);
  registerCommands(app, services);

  app.get<{ Params: Id; Querystring: HistoryQuery }>(
    '/api/ui/sessions/:id/snapshot',
    { schema: { params: idParams, querystring: object({ history_limit: text, before: text }) } },
    async (request) => snapshots.get(request.params.id, request.query),
  );

  registerModels(app, services);
}

function registerMetadata(app: FastifyInstance, services: ApiServices): void {
  app.post<{ Params: Id; Body: { turn_ids: Array<string> } }>(
    '/api/ui/sessions/:id/read',
    {
      schema: {
        params: idParams,
        body: object({ turn_ids: { type: 'array', items: { type: 'string', minLength: 1 } } }, [
          'turn_ids',
        ]),
      },
    },
    async (request) => {
      required(services, request.params.id);

      return {
        session: sessionMetadata(
          services.sessions.markRead(request.params.id, request.body.turn_ids),
        ),
      };
    },
  );

  app.patch<{ Params: Id; Body: Metadata }>(
    '/api/ui/sessions/:id',
    {
      schema: {
        params: idParams,
        body: object({ name: nullableText, pinned_at: nullableText, archived_at: nullableText }),
      },
    },
    async (request) => {
      required(services, request.params.id);

      if (request.body.name === null) throw new ApiError(422, 'Name is required');

      return {
        session: sessionMetadata(
          services.sessions.updateMetadata(request.params.id, {
            ...request.body,
            name: request.body.name,
          }),
        ),
      };
    },
  );

  app.delete<{ Params: Id }>(
    '/api/ui/sessions/:id',
    { schema: { params: idParams } },
    async (request) => {
      required(services, request.params.id);

      throw new ApiError(
        409,
        'Bot conversations are permanent. Archive the bot to preserve its history.',
      );
    },
  );

  for (const action of ['open', 'stop'] as const) {
    app.post<{ Params: Id }>(
      `/api/ui/sessions/:id/${action}`,
      { schema: { params: idParams } },
      async (request, reply) => {
        required(services, request.params.id);
        await services.sessions[action](request.params.id);

        return reply.code(204).send();
      },
    );
  }
}

async function submitPrompt(services: ApiServices, id: string, command: PromptCommand) {
  const result: { input: TurnInput } | { error: string } = command.attachments?.length
    ? await attachedTurn(command.message, command.attachments)
    : { input: { message: command.message } };
  if ('error' in result) throw new ApiError(422, result.error);

  const { view } = await services.sessions.open(id);
  const modelInput = view.model?.input;
  if (result.input.images?.length && modelInput && !modelInput.includes('image'))
    throw new ApiError(
      422,
      'The selected model does not support images. Choose an image-capable model.',
    );

  services.sessions.submitTurn(id, `web:${crypto.randomUUID()}`, 'web', result.input);
}

function registerCommands(app: FastifyInstance, services: ApiServices): void {
  app.delete<{ Params: Id & { turnId: string } }>(
    '/api/ui/sessions/:id/queue/:turnId',
    { schema: { params: object({ id: text, turnId: text }, ['id', 'turnId']) } },
    async (request, reply) => {
      services.sessions.cancelQueuedTurn(request.params.id, request.params.turnId);

      return reply.code(204).send();
    },
  );

  app.post<{ Params: Id; Body: Command }>(
    '/api/ui/sessions/:id/command',
    { schema: { params: idParams, body: commandBody } },
    async (request, reply) => {
      const id = request.params.id;

      required(services, id);

      const command = request.body;

      if (command.type === 'prompt' || command.type === 'follow_up' || command.type === 'steer') {
        await submitPrompt(services, id, command);

        return reply.code(204).send();
      }

      const result = await services.sessions.command(id, command);

      if (!result.success) throw new ApiError(422, 'Command rejected');

      return reply.code(204).send();
    },
  );

  app.post<{ Params: Id; Body: DialogResponse }>(
    '/api/ui/sessions/:id/respond',
    { schema: { params: idParams, body: responseBody } },
    async (request, reply) => {
      required(services, request.params.id);
      await services.sessions.respond(request.params.id, request.body);

      return reply.code(204).send();
    },
  );
}

function registerModels(app: FastifyInstance, services: ApiServices): void {
  app.get<{ Querystring: { session_id?: string } }>(
    '/api/ui/models',
    { schema: { querystring: object({ session_id: text }) } },
    async (request) => {
      const id = request.query.session_id;

      if (id) required(services, id);

      const current = id ? services.sessions.snapshot(id).view.model : null;
      const models = await services.sessions.availableModels(id, current);

      if (!id) return { models, thinking_levels: thinkingLevels };

      const supported = await services.sessions.command(id, {
        type: 'get_available_thinking_levels',
      });

      if (!supported.success) throw new ApiError(422, 'Could not load supported thinking levels');

      return { models, thinking_levels: supported.data?.levels ?? [] };
    },
  );
}
