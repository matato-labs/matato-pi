import type { FastifyInstance, FastifyRequest } from 'fastify';

import type { JsonObject, JsonValue } from '../../domain/sessions/index.ts';
import type { ApiServices } from './index.ts';
import { ApiError } from './errors.ts';

const empty = { type: 'object', properties: {}, additionalProperties: false };
const id: JsonObject = { anyOf: [{ type: 'string', maxLength: 128 }, { type: 'integer' }] };

function requestSchema(method: string, params: JsonObject, notification = false): JsonObject {
  const properties: JsonObject = { jsonrpc: { const: '2.0' }, method: { const: method }, params };
  if (!notification) properties.id = id;
  return {
    type: 'object',
    additionalProperties: false,
    properties,
    required: notification
      ? ['jsonrpc', 'method']
      : [
          'jsonrpc',
          'method',
          'id',
          ...(['initialize', 'tools/call'].includes(method) ? ['params'] : []),
        ],
  };
}

const bodySchema = {
  oneOf: [
    requestSchema('initialize', {
      type: 'object',
      additionalProperties: false,
      properties: {
        protocolVersion: { enum: ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'] },
        capabilities: empty,
        clientInfo: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string', maxLength: 128 },
            version: { type: 'string', maxLength: 128 },
          },
          required: ['name', 'version'],
        },
      },
      required: ['protocolVersion', 'capabilities', 'clientInfo'],
    }),
    requestSchema('ping', empty),
    requestSchema('notifications/initialized', empty, true),
    requestSchema('tools/list', empty),
    requestSchema('tools/call', {
      type: 'object',
      additionalProperties: false,
      properties: { name: { type: 'string', maxLength: 100 }, arguments: { type: 'object' } },
      required: ['name'],
    }),
  ],
};

type RpcRequest = { jsonrpc: '2.0'; id?: string | number; method: string; params?: JsonObject };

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

function credential(request: FastifyRequest, services: ApiServices) {
  const scope = services.bridge.scope(request.headers.authorization);
  if (!scope) throw new ApiError(401, 'unauthorized');
  const { sessionId, agentId, generation } = scope;
  if (request.headers['x-matato-pi-session'] !== sessionId || agentId === null)
    throw new ApiError(403, 'invalid_session_context');
  try {
    if (!isCurrentSession(services, { sessionId, agentId, generation })) throw new Error('stale');
  } catch {
    throw new ApiError(403, 'invalid_session_context');
  }
  return { sessionId, generation };
}

export function registerBrowserMcp(app: FastifyInstance, services: ApiServices): void {
  app.post<{ Body: RpcRequest }>(
    '/api/internal/browser/mcp',
    {
      bodyLimit: 16_384,
      schema: { body: bodySchema, querystring: empty },
      preValidation: async (request) => {
        credential(request, services);
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store').type('application/json');
      const scope = credential(request, services);
      const { method, id, params = {} } = request.body;
      if (method === 'notifications/initialized') return reply.code(204).send();
      let result: JsonValue;
      if (method === 'initialize') {
        result = {
          protocolVersion: params.protocolVersion ?? '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'matato-browser', version: '1' },
        };
      } else if (method === 'ping') {
        result = {};
      } else {
        try {
          result = await services.browser.bot(
            scope.sessionId,
            scope.generation,
            method === 'tools/list'
              ? { type: 'list' }
              : { type: 'call', name: params.name as string, arguments: params.arguments ?? {} },
          );
        } catch {
          // Page/tool details must not reach diagnostics or the client on failure.
          return {
            jsonrpc: '2.0',
            id,
            error: {
              code: -32000,
              message: 'Browser unavailable or paused; no retry of uncertain work',
            },
          };
        }
      }
      return { jsonrpc: '2.0', id, result };
    },
  );
}
