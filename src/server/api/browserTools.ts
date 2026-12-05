import type { HttpApp, HttpContext } from '../httpLifecycle.ts';
import { validate } from './input.ts';

import { BrowserStartupError } from '../../domain/browser/index.ts';
import type { JsonObject } from '../../domain/sessions/index.ts';
import type { ApiServices } from './index.ts';
import { ApiError } from './errors.ts';
import { object } from './schema.ts';

function isCurrentSession(
  services: ApiServices,
  scope: { sessionId: string; agentId: number; generation: string },
): boolean {
  const peer = services.sessions.peerContext(scope.sessionId);
  const agent = services.agents.get(scope.agentId);
  const session = services.sessions.get(scope.sessionId);
  return Boolean(
    session &&
    !session.archived_at &&
    agent &&
    !agent.archived_at &&
    !agent.deleted_at &&
    peer.status !== 'stopped' &&
    peer.agent_id === scope.agentId &&
    peer.generation === scope.generation,
  );
}

function credential(request: HttpContext, services: ApiServices) {
  const scope = services.bridge.scope(request.req.header('authorization'));
  if (!scope) throw new ApiError(401, 'unauthorized');
  const { sessionId, agentId, generation } = scope;
  if (request.req.header('x-matato-pi-session') !== sessionId || agentId === null)
    throw new ApiError(403, 'invalid_session_context');
  try {
    if (!isCurrentSession(services, { sessionId, agentId, generation })) throw new Error('stale');
  } catch {
    throw new ApiError(403, 'invalid_session_context');
  }
  return { sessionId, generation };
}

export function registerBrowserTools(app: HttpApp, services: ApiServices): void {
  app.post(
    '/api/internal/browser/tools',
    validate<{ name: string; arguments: JsonObject }>(
      {
        body: object(
          {
            name: { type: 'string', maxLength: 100 },
            arguments: object({}, [], true),
          },
          ['name', 'arguments'],
        ),
        query: object({}),
      },
      {
        limit: 16_384,
        beforeValidate: (c) => {
          credential(c, services);
        },
      },
    ),
    async (c) => {
      c.header('Cache-Control', 'no-store');
      const { sessionId, generation } = credential(c, services);

      try {
        return c.json(
          await services.browser.bot(sessionId, generation, {
            type: 'call',
            name: c.req.valid('json').name,
            arguments: c.req.valid('json').arguments,
          }),
        );
      } catch (error) {
        if (error instanceof BrowserStartupError) throw new ApiError(409, error.message);
        throw new ApiError(409, 'Browser unavailable; no retry of uncertain work');
      }
    },
  );
}
