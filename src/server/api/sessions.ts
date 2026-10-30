import type { FastifyInstance } from 'fastify';
import type {
  DialogResponse,
  JsonValue,
  RegisterSession,
  RpcCommand,
  SessionFilters,
} from '../../domain/sessions/index.js';
import { thinkingLevels } from '../../domain/settings/index.js';
import type { ApiServices } from './index.js';
import { ApiError } from './errors.js';
import { commandBody, idParams, nullableText, object, registrationBody, responseBody, text } from './schema.js';
import type { Snapshots } from './events.js';

type Id = { id: string };
type Registration = Omit<RegisterSession, 'session_file' | 'name'> & { session_file?: string | null; name?: JsonValue };
type Metadata = { name?: string | null; pinned_at?: string | null; archived_at?: string | null };
type ListQuery = { agent_id?: string; search?: string; archived?: 'true' | 'false'; page?: string };
type Command =
  | Extract<RpcCommand, { type: 'prompt' | 'steer' | 'follow_up' | 'set_model' | 'set_thinking_level' }>
  | { type: 'abort' };
function required(services: ApiServices, id: string) {
  const session = services.sessions.get(id);
  if (!session) throw new ApiError(404, 'Session not found');
  return session;
}
function filters(query: ListQuery): SessionFilters {
  const agentId = query.agent_id ? Number(query.agent_id) : null;
  if (agentId !== null && (!/^\d+$/.test(query.agent_id!) || !Number.isSafeInteger(agentId)))
    throw new ApiError(422, 'Invalid agent');
  return { agentId, search: query.search ?? '', archived: query.archived === 'true' };
}
function pageNumber(value = '1'): number {
  const page = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(page) || page < 1) throw new ApiError(422, 'Invalid page');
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
export function registerSessions(app: FastifyInstance, services: ApiServices, snapshots: Snapshots): void {
  app.post<{ Body: Registration }>('/api/sessions', { schema: { body: registrationBody } }, async (request, reply) => {
    const input = request.body;
    if (Object.keys(input).length === 0)
      return reply.code(201).send({ session: await services.sessions.createGeneral() });
    if (input.session_file === undefined) throw new ApiError(422, 'session_file is required to register a session');
    if (input.session_file === null) throw new ApiError(422, 'Session file not found');
    return reply.code(201).send({
      session: services.sessions.register({
        session_file: input.session_file,
        pi_session_id: input.pi_session_id,
        name: typeof input.name === 'string' ? input.name : undefined,
      }),
    });
  });
  app.get<{ Querystring: ListQuery }>(
    '/api/ui/sessions',
    {
      schema: {
        querystring: object({ agent_id: text, search: text, archived: { enum: ['true', 'false'] }, page: text }),
      },
    },
    async (request) => {
      const page = pageNumber(request.query.page);
      const selection = filters(request.query);
      const total = sessionCount(services, selection);
      return {
        sessions: services.sessions.list({ ...selection, limit: 50, offset: (page - 1) * 50 }),
        total,
        page,
        page_size: 50,
      };
    },
  );
  app.post<{ Body: { agent_id?: number | null } }>(
    '/api/ui/sessions',
    { schema: { body: object({ agent_id: { type: ['integer', 'null'] } }) } },
    async (request, reply) => {
      const id = request.body.agent_id;
      const session = id == null ? await services.sessions.createGeneral() : await services.sessions.createForAgent(id);
      return reply.code(201).send({ session });
    },
  );
  registerMetadata(app, services);
  registerCommands(app, services);
  app.get<{ Params: Id }>('/api/ui/sessions/:id/snapshot', { schema: { params: idParams } }, async (request) =>
    snapshots.get(request.params.id),
  );
  registerModels(app, services);
}
function registerMetadata(app: FastifyInstance, services: ApiServices): void {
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
        session: services.sessions.updateMetadata(request.params.id, { ...request.body, name: request.body.name }),
      };
    },
  );
  app.delete<{ Params: Id }>('/api/ui/sessions/:id', { schema: { params: idParams } }, async (request, reply) => {
    required(services, request.params.id);
    await services.sessions.delete(request.params.id);
    return reply.code(204).send();
  });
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
function registerCommands(app: FastifyInstance, services: ApiServices): void {
  app.post<{ Params: Id; Body: Command }>(
    '/api/ui/sessions/:id/command',
    { schema: { params: idParams, body: commandBody } },
    async (request, reply) => {
      const id = request.params.id;
      required(services, id);
      const command = request.body;
      if (command.type === 'prompt' || command.type === 'follow_up') {
        await services.sessions.open(id);
        services.sessions.submitTurn(id, `web:${crypto.randomUUID()}`, 'web', { message: command.message });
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
      const supported = await services.sessions.command(id, { type: 'get_available_thinking_levels' });
      if (!supported.success) throw new ApiError(422, 'Could not load supported thinking levels');
      return { models, thinking_levels: supported.data?.levels ?? [] };
    },
  );
}
