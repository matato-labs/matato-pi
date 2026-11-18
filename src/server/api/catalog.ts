import type { FastifyInstance } from 'fastify';

import type { AgentInput } from '../../domain/agents/index.ts';
import type { Automation, AutomationInput } from '../../domain/automations/index.ts';
import type { SettingsInput } from '../../domain/settings/index.ts';

import type { ApiServices } from './index.ts';
import { ApiError, numericId } from './errors.ts';
import { agentBody, automationBody, idParams, nullableText, object, text } from './schema.ts';

type Id = { id: string };

type CastBoolean = boolean | 'true' | 'false' | '1' | '0' | null;

type AutomationBody = Omit<AutomationInput, 'agent_id' | 'enabled' | 'can_overlap'> & {
  agent_id?: number | string | null;
  enabled?: CastBoolean;
  can_overlap?: CastBoolean;
};

const castBoolean = (value: CastBoolean | undefined) =>
  typeof value === 'string' ? value === 'true' || value === '1' : value;

function automationInput(body: AutomationBody): AutomationInput {
  const agent = body.agent_id;
  const agentId = typeof agent === 'string' ? (agent === '' ? null : Number(agent)) : agent;

  return {
    ...body,
    agent_id: agentId,
    enabled: castBoolean(body.enabled),
    can_overlap: castBoolean(body.can_overlap),
  };
}

const automation = ({
  id,
  agent_id,
  session_id,
  job_name,
  enabled,
  schedule,
  user_prompt,
  can_overlap,
}: Automation) => ({
  id,
  agent_id,
  session_id,
  job_name,
  enabled,
  schedule,
  user_prompt,
  can_overlap,
});

/**
 * Register automation CRUD routes with input conversion and public response fields.
 * @param app - Fastify scope that receives the routes.
 * @param services - Application services used to manage automations.
 * @returns Nothing; routes are registered on the supplied scope.
 */
export function registerAutomations(app: FastifyInstance, services: ApiServices): void {
  const service = services.automations;

  app.get('/api/automations', async () => ({ automations: service.list().map(automation) }));

  app.get<{ Params: Id }>(
    '/api/automations/:id',
    { schema: { params: idParams } },
    async (request) => {
      const record = service.get(numericId(request.params.id, 'Automation'));

      if (!record) throw new ApiError(404, 'Automation not found');

      return { automation: automation(record) };
    },
  );

  app.post<{ Body: AutomationBody }>(
    '/api/automations',
    { schema: { body: automationBody } },
    async (request, reply) =>
      reply
        .code(201)
        .send({ automation: automation(service.create(automationInput(request.body))) }),
  );

  app.route<{ Params: Id; Body: AutomationBody }>({
    method: ['PUT', 'PATCH'],
    url: '/api/automations/:id',
    schema: { params: idParams, body: automationBody },
    handler: async (request) => ({
      automation: automation(
        service.update(numericId(request.params.id, 'Automation'), automationInput(request.body)),
      ),
    }),
  });

  app.delete<{ Params: Id }>(
    '/api/automations/:id',
    { schema: { params: idParams } },
    async (request, reply) => {
      service.delete(numericId(request.params.id, 'Automation'));

      return reply.code(204).send();
    },
  );
}

/**
 * Register agent listing, creation, update, and deletion routes.
 * @param app - Fastify scope that receives the routes.
 * @param services - Application services used to manage agents.
 * @returns Nothing; routes are registered on the supplied scope.
 */
export function registerAgents(app: FastifyInstance, services: ApiServices): void {
  const service = services.agents;

  app.get('/api/ui/bot-groups', async () => ({ groups: service.listGroups() }));

  app.post<{ Body: { name: string } }>(
    '/api/ui/bot-groups',
    { schema: { body: object({ name: text }, ['name']) } },
    async (request, reply) =>
      reply.code(201).send({ group: service.createGroup(request.body.name) }),
  );

  app.get<{ Querystring: { include_archived?: 'true' | 'false' } }>(
    '/api/ui/agents',
    { schema: { querystring: object({ include_archived: { enum: ['true', 'false'] } }) } },
    async (request) => {
      const unreadAgents = new Set(services.sessions.unreadAgentIds());
      const workingAgents = new Set(services.sessions.workingAgentIds());

      return {
        agents: service
          .list({ includeArchived: request.query.include_archived === 'true' })
          .map((agent) => ({
            ...agent,
            has_unread: unreadAgents.has(agent.id),
            is_working: workingAgents.has(agent.id),
          })),
      };
    },
  );

  app.post<{ Body: AgentInput }>(
    '/api/ui/agents',
    { schema: { body: agentBody } },
    async (request, reply) => reply.code(201).send({ agent: service.create(request.body) }),
  );

  app.patch<{ Params: Id; Body: AgentInput }>(
    '/api/ui/agents/:id',
    { schema: { params: idParams, body: agentBody } },
    async (request) => ({
      agent: service.update(numericId(request.params.id, 'Agent'), request.body),
    }),
  );

  app.post<{ Params: Id }>(
    '/api/ui/agents/:id/reset-session',
    { schema: { params: idParams } },
    async (request, reply) => {
      await services.sessions.resetForAgent(numericId(request.params.id, 'Agent'));

      return reply.code(204).send();
    },
  );

  app.delete<{ Params: Id }>(
    '/api/ui/agents/:id',
    { schema: { params: idParams } },
    async (request, reply) => {
      await services.deleteAgent(numericId(request.params.id, 'Agent'));

      return reply.code(204).send();
    },
  );
}

/**
 * Register settings, secret management, and diagnostics routes.
 * @param app - Fastify scope that receives the routes.
 * @param services - Application services; secret responses expose metadata, not values.
 * @returns Nothing; routes are registered on the supplied scope.
 */
export function registerSettings(app: FastifyInstance, services: ApiServices): void {
  const service = services.settings;

  app.get('/api/ui/settings', async () => {
    const { model, thinking_level, timezone } = service.get();

    return {
      configuration: { model, thinking_level, timezone },
      secrets_configured: service.secretsConfigured(),
    };
  });

  app.patch<{ Body: SettingsInput }>(
    '/api/ui/settings',
    {
      schema: {
        body: object({ model: nullableText, thinking_level: nullableText, timezone: nullableText }),
      },
    },
    async (request, reply) => {
      service.update(request.body);

      return reply.code(204).send();
    },
  );

  app.get('/api/ui/secrets', async () => ({
    secrets: service.listSecrets(),
    configured: service.secretsConfigured(),
  }));

  app.put<{
    Params: { key: string };
    Querystring: { key?: string };
    Body: { exactKey?: string; value: string };
  }>(
    '/api/ui/secrets/:key',
    {
      schema: {
        params: object({ key: text }, ['key']),
        querystring: object({ key: text }),
        body: object({ exactKey: text, value: text }, ['value']),
      },
    },
    async (request, reply) => {
      const key = request.body.exactKey ?? request.query.key ?? request.params.key;

      if (
        request.headers['if-none-match'] === '*' &&
        service.listSecrets().some((secret) => secret.key === key)
      )
        throw new ApiError(412, 'Secret already exists. Confirm replacement before saving.');

      service.putSecret({ key, value: request.body.value });

      return reply.code(204).send();
    },
  );

  app.delete<{
    Params: { key: string };
    Querystring: { key?: string };
    Body: { exactKey?: string };
  }>(
    '/api/ui/secrets/:key',
    {
      schema: {
        params: object({ key: text }, ['key']),
        querystring: object({ key: text }),
        body: object({ exactKey: text }),
      },
      preValidation: async (request) => {
        if (request.body === undefined) request.body = {};
      },
    },
    async (request, reply) => {
      service.deleteSecret(request.body.exactKey ?? request.query.key ?? request.params.key);

      return reply.code(204).send();
    },
  );

  app.get('/api/ui/diagnostics', async () => services.diagnostics.snapshot());
}
