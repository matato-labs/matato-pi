import { httpOnly } from '../webSocketTransport.ts';
import type { HttpApp } from '../httpLifecycle.ts';
import { noStore, validate } from './input.ts';

import type { AgentInput } from '../../domain/agents/index.ts';
import type { Automation, AutomationInput } from '../../domain/automations/index.ts';
import type { SettingsInput } from '../../domain/settings/index.ts';
import { speechProviders, type VoiceSettings } from '../../shared/speech.ts';

import type { ApiServices } from './index.ts';
import { ApiError, numericId } from './errors.ts';
import { agentBody, automationBody, idParams, nullableText, object, text } from './schema.ts';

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
 * @param app - Hono application that receives the routes.
 * @param services - Application services used to manage automations.
 * @returns Nothing; routes are registered on the supplied scope.
 */
export function registerAutomations(app: HttpApp, services: ApiServices): void {
  const service = services.automations;

  app.get('/api/automations', httpOnly, (c) =>
    c.json({ automations: service.list().map(automation) }),
  );

  app.get('/api/automations/:id', validate({ params: idParams }), (c) => {
    const record = service.get(numericId(c.req.param('id'), 'Automation'));

    if (!record) throw new ApiError(404, 'Automation not found');

    return c.json({ automation: automation(record) });
  });

  app.post('/api/automations', validate<AutomationBody>({ body: automationBody }), (c) =>
    c.json({ automation: automation(service.create(automationInput(c.req.valid('json')))) }, 201),
  );

  app.on(
    ['PUT', 'PATCH'],
    '/api/automations/:id',
    validate<AutomationBody>({ params: idParams, body: automationBody }),
    (c) =>
      c.json({
        automation: automation(
          service.update(
            numericId(c.req.param('id'), 'Automation'),
            automationInput(c.req.valid('json')),
          ),
        ),
      }),
  );

  app.delete('/api/automations/:id', validate({ params: idParams }), (c) => {
    service.delete(numericId(c.req.param('id'), 'Automation'));

    return c.body(null, 204);
  });
}

/**
 * Register agent listing, creation, update, and deletion routes.
 * @param app - Hono application that receives the routes.
 * @param services - Application services used to manage agents.
 * @returns Nothing; routes are registered on the supplied scope.
 */
export function registerAgents(app: HttpApp, services: ApiServices): void {
  const service = services.agents;

  app.get('/api/ui/bot-groups', httpOnly, (c) => c.json({ groups: service.listGroups() }));

  app.post(
    '/api/ui/bot-groups',
    validate<{ name: string }>({ body: object({ name: text }, ['name']) }),
    (c) => c.json({ group: service.createGroup(c.req.valid('json').name) }, 201),
  );

  app.get(
    '/api/ui/agents',
    validate<never, { include_archived?: 'true' | 'false' }>({
      query: object({ include_archived: { enum: ['true', 'false'] } }),
    }),
    (c) => {
      const unreadAgents = new Set(services.sessions.unreadAgentIds());
      const workingAgents = new Set(services.sessions.workingAgentIds());

      return c.json({
        agents: service
          .list({ includeArchived: c.req.valid('query').include_archived === 'true' })
          .map((agent) => ({
            ...agent,
            has_unread: unreadAgents.has(agent.id),
            is_working: workingAgents.has(agent.id),
          })),
      });
    },
  );

  app.post('/api/ui/agents', validate<AgentInput>({ body: agentBody }), (c) =>
    c.json({ agent: service.create(c.req.valid('json')) }, 201),
  );

  app.patch(
    '/api/ui/agents/:id',
    validate<AgentInput>({ params: idParams, body: agentBody }),
    (c) =>
      c.json({
        agent: service.update(numericId(c.req.param('id'), 'Agent'), c.req.valid('json')),
      }),
  );

  app.post('/api/ui/agents/:id/reset-session', validate({ params: idParams }), async (c) => {
    await services.sessions.resetForAgent(numericId(c.req.param('id'), 'Agent'));

    return c.body(null, 204);
  });

  app.delete('/api/ui/agents/:id', validate({ params: idParams }), async (c) => {
    await services.deleteAgent(numericId(c.req.param('id'), 'Agent'));

    return c.body(null, 204);
  });
}

/**
 * Register settings, secret management, and diagnostics routes.
 * @param app - Hono application that receives the routes.
 * @param services - Application services; secret responses expose metadata, not values.
 * @returns Nothing; routes are registered on the supplied scope.
 */
export function registerSettings(app: HttpApp, services: ApiServices): void {
  const service = services.settings;

  app.get('/api/ui/settings', httpOnly, (c) => {
    const { model, thinking_level, timezone } = service.get();

    return c.json({
      configuration: { model, thinking_level, timezone },
      secrets_configured: service.secretsConfigured(),
    });
  });

  app.patch(
    '/api/ui/settings',
    validate<SettingsInput>({
      body: object({ model: nullableText, thinking_level: nullableText, timezone: nullableText }),
    }),
    (c) => {
      service.update(c.req.valid('json'));

      return c.body(null, 204);
    },
  );

  const provider = { enum: [...speechProviders] };

  app.get('/api/ui/settings/voice', httpOnly, noStore, (c) =>
    c.json({ voice: service.getVoice() }),
  );

  app.put(
    '/api/ui/settings/voice',
    validate<VoiceSettings>({
      body: object({ sttProvider: provider, ttsProvider: provider }, [
        'sttProvider',
        'ttsProvider',
      ]),
    }),
    (c) => c.json({ voice: service.updateVoice(c.req.valid('json')) }),
  );

  app.get('/api/ui/secrets', httpOnly, (c) =>
    c.json({
      secrets: service.listSecrets(),
      configured: service.secretsConfigured(),
    }),
  );

  app.put(
    '/api/ui/secrets/:key',
    validate<{ exactKey?: string; value: string }, { key?: string }>({
      params: object({ key: text }, ['key']),
      query: object({ key: text }),
      body: object({ exactKey: text, value: text }, ['value']),
    }),
    (c) => {
      const key = c.req.valid('json').exactKey ?? c.req.valid('query').key ?? c.req.param('key');

      if (
        c.req.header('if-none-match') === '*' &&
        service.listSecrets().some((secret) => secret.key === key)
      )
        throw new ApiError(412, 'Secret already exists. Confirm replacement before saving.');

      service.putSecret({ key, value: c.req.valid('json').value });

      return c.body(null, 204);
    },
  );

  app.delete(
    '/api/ui/secrets/:key',
    validate<{ exactKey?: string }, { key?: string }>(
      {
        params: object({ key: text }, ['key']),
        query: object({ key: text }),
        body: object({ exactKey: text }),
      },
      { defaultEmpty: true },
    ),
    (c) => {
      service.deleteSecret(
        c.req.valid('json').exactKey ?? c.req.valid('query').key ?? c.req.param('key'),
      );

      return c.body(null, 204);
    },
  );

  app.get('/api/ui/diagnostics', httpOnly, async (c) =>
    c.json(await services.diagnostics.snapshot()),
  );
}
