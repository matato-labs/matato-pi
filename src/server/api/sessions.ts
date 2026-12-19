import type { HttpApp } from '../httpLifecycle.ts';
import { validate } from './input.ts';

import type { DialogResponse, RpcCommand, SessionFilters } from '../../domain/sessions/index.ts';
import { thinkingLevels } from '../../domain/settings/index.ts';
import type { AttachmentUpload } from '../../shared/attachments.ts';
import { saveAttachments } from '../attachments.ts';

import type { ApiServices } from './index.ts';
import { ApiError } from './errors.ts';
import { sessionMetadata } from './sessionMetadata.ts';
import { commandBody, idParams, nullableText, object, responseBody, text } from './schema.ts';
import type { Snapshots } from './events.ts';
import type { HistoryQuery } from './sessionHistory.ts';
import { registerVoiceTurns } from './voiceTurns.ts';

type Metadata = { name?: string | null; pinned_at?: string | null; archived_at?: string | null };

type ListQuery = { agent_id?: string; search?: string; archived?: 'true' | 'false'; page?: string };

type PromptCommand = Extract<RpcCommand, { type: 'prompt' | 'steer' | 'follow_up' }> & {
  attachments?: Array<AttachmentUpload>;
};

type Command =
  | PromptCommand
  | { type: 'abort' }
  | Extract<RpcCommand, { type: 'set_model' | 'set_thinking_level' }>;

function required(services: ApiServices, id: string) {
  const session = services.sessions.get(id);

  if (!session) throw new ApiError(404, 'Session not found');

  if (session.source === 'voice' && session.archived_at)
    throw new ApiError(409, 'This call has ended.');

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
 * @param app - Hono application that receives the routes.
 * @param services - Session services used by the route handlers.
 * @param snapshots - Shared snapshot lookup with cached display hints.
 * @returns Nothing; routes are registered on the supplied scope.
 */
export function registerSessions(app: HttpApp, services: ApiServices, snapshots: Snapshots): void {
  app.post('/api/sessions', validate(), () => {
    throw new ApiError(422, 'Sessions belong to bots. Create a bot to start a conversation.');
  });

  app.get(
    '/api/ui/sessions',
    validate<never, ListQuery>({
      query: object({
        agent_id: text,
        search: text,
        archived: { enum: ['true', 'false'] },
        page: text,
      }),
    }),
    (c) => {
      const page = pageNumber(c.req.valid('query').page);
      const selection = filters(c.req.valid('query'));
      const total = sessionCount(services, selection);

      return c.json({
        sessions: services.sessions
          .list({ ...selection, limit: 50, offset: (page - 1) * 50 })
          .map(sessionMetadata),
        total,
        page,
        page_size: 50,
      });
    },
  );

  app.post(
    '/api/ui/sessions',
    validate<{ agent_id: number }>({
      body: object({ agent_id: { type: 'integer', minimum: 1 } }, ['agent_id']),
    }),
    async (c) => {
      const { agent_id: agentId } = c.req.valid('json');
      if (!services.agents.get(agentId)) throw new ApiError(422, 'Agent not found');

      const session = await services.sessions.createForAgent(agentId, { start: false });

      return c.json({ session: sessionMetadata(session) }, 200);
    },
  );

  registerMetadata(app, services);
  registerCommands(app, services);
  registerVoiceTurns(app, services.sessions, services.decisions);

  app.get(
    '/api/ui/sessions/:id/snapshot',
    validate<never, HistoryQuery>({
      params: idParams,
      query: object({ history_limit: text, before: text }),
    }),
    (c) => c.json(snapshots.get(c.req.param('id'), c.req.valid('query'))),
  );

  registerModels(app, services);
}

function registerMetadata(app: HttpApp, services: ApiServices): void {
  app.post(
    '/api/ui/sessions/:id/read',
    validate<{ turn_ids: Array<string> }>({
      params: idParams,
      body: object({ turn_ids: { type: 'array', items: { type: 'string', minLength: 1 } } }, [
        'turn_ids',
      ]),
    }),
    (c) => {
      required(services, c.req.param('id'));

      return c.json({
        session: sessionMetadata(
          services.sessions.markRead(c.req.param('id'), c.req.valid('json').turn_ids),
        ),
      });
    },
  );

  app.patch(
    '/api/ui/sessions/:id',
    validate<Metadata>({
      params: idParams,
      body: object({ name: nullableText, pinned_at: nullableText, archived_at: nullableText }),
    }),
    (c) => {
      const session = required(services, c.req.param('id'));
      if (session.source === 'voice') throw new ApiError(409, 'Use voice controls for this call.');

      const metadata = c.req.valid('json');
      if (metadata.name === null) throw new ApiError(422, 'Name is required');

      return c.json({
        session: sessionMetadata(
          services.sessions.updateMetadata(c.req.param('id'), {
            ...metadata,
            name: metadata.name,
          }),
        ),
      });
    },
  );

  app.delete('/api/ui/sessions/:id', validate({ params: idParams }), (c) => {
    required(services, c.req.param('id'));

    throw new ApiError(
      409,
      'Bot conversations are permanent. Archive the bot to preserve its history.',
    );
  });

  for (const action of ['open', 'stop'] as const) {
    app.post(`/api/ui/sessions/:id/${action}`, validate({ params: idParams }), async (c) => {
      required(services, c.req.param('id'));
      await services.sessions[action](c.req.param('id'));

      return c.body(null, 204);
    });
  }
}

async function submitPrompt(services: ApiServices, id: string, command: PromptCommand) {
  if (!command.attachments?.length) {
    await services.sessions.submitWebPrompt(id, command.message, command.type);
    return;
  }

  const result = await saveAttachments(
    services.paths.workspace,
    command.message,
    command.attachments,
  );
  if (result.error !== undefined) throw new ApiError(422, result.error);

  try {
    await services.sessions.submitWebPrompt(id, result.message, command.type);
  } catch (error) {
    await result.discard();
    throw error;
  }
}

function registerCommands(app: HttpApp, services: ApiServices): void {
  app.delete(
    '/api/ui/sessions/:id/queue/:turnId',
    validate({ params: object({ id: text, turnId: text }, ['id', 'turnId']) }),
    (c) => {
      services.sessions.cancelQueuedTurn(c.req.param('id'), c.req.param('turnId'));

      return c.body(null, 204);
    },
  );

  app.post(
    '/api/ui/sessions/:id/command',
    validate<Command>({ params: idParams, body: commandBody }),
    async (c) => {
      const id = c.req.param('id');

      const session = required(services, id);
      const command = c.req.valid('json');
      if (session.source === 'voice' && command.type !== 'abort')
        throw new ApiError(409, 'Use voice controls for this call.');

      if (command.type === 'prompt' || command.type === 'follow_up' || command.type === 'steer') {
        await submitPrompt(services, id, command);

        return c.body(null, 204);
      }

      const result = await services.sessions.command(id, command);

      if (!result.success) throw new ApiError(422, 'Command rejected');

      return c.body(null, 204);
    },
  );

  app.post(
    '/api/ui/sessions/:id/respond',
    validate<DialogResponse>({ params: idParams, body: responseBody }),
    async (c) => {
      required(services, c.req.param('id'));
      await services.sessions.respond(c.req.param('id'), c.req.valid('json'));

      return c.body(null, 204);
    },
  );
}

function registerModels(app: HttpApp, services: ApiServices): void {
  app.get(
    '/api/ui/models',
    validate<never, { session_id?: string }>({ query: object({ session_id: text }) }),
    async (c) => {
      const id = c.req.valid('query').session_id;

      if (id) required(services, id);

      const current = id ? services.sessions.snapshot(id).view.model : null;
      const models = await services.sessions.availableModels(id, current);

      if (!id) return c.json({ models, thinking_levels: thinkingLevels });

      const supported = await services.sessions.command(id, {
        type: 'get_available_thinking_levels',
      });

      if (!supported.success) throw new ApiError(422, 'Could not load supported thinking levels');

      return c.json({ models, thinking_levels: supported.data?.levels ?? [] });
    },
  );
}
