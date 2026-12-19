import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { Hono } from 'hono';
import { Value } from 'typebox/value';

import type { JsonObject } from '../../domain/sessions/index.ts';
import { ApiError } from '../api/errors.ts';
import { noStore } from '../api/input.ts';
import { source } from '../api/internal.ts';
import type { ApiServices } from '../api/services.ts';
import type { HttpApp, HttpContext, ServerEnv } from '../httpLifecycle.ts';
import type { BridgeScope } from '../security.ts';
import { readBody } from '../requestBody.ts';
import { httpOnly } from '../webSocketTransport.ts';
import { tools } from './catalog.ts';
import { message, type McpContext } from './types.ts';

const catalog = tools.map(({ name, label, description, parameters }) => ({
  name,
  title: label,
  description,
  inputSchema: parameters,
}));

function authorize(c: HttpContext, services: ApiServices) {
  const session = source(c, services, true);
  if (session.agent_id === null) throw new ApiError(403, 'Bot profile required');
  services.agents.requireActive(session.agent_id);
  return session;
}

// Mount the same validated action handlers as HTTP, without making a network round trip.
function actionDispatch(actions: HttpApp) {
  const router = new Hono<{
    Bindings: ServerEnv['Bindings'] & ServerEnv['Variables'];
    Variables: ServerEnv['Variables'];
  }>();
  router.use(async (c, next) => {
    c.set('isClosing', c.env.isClosing);
    await next();
  });
  router.route('/', actions);

  return (c: HttpContext, sessionId: string): McpContext['request'] =>
    (method, path, body) => {
      const headers = new Headers({
        authorization: c.req.header('authorization')!,
        'x-matato-pi-session': sessionId,
      });
      if (body) headers.set('content-type', 'application/json');
      const request = new Request(`http://localhost/api/${path}`, {
        method,
        headers,
        body: JSON.stringify(body),
        signal: c.req.raw.signal,
      });
      return Promise.resolve(router.fetch(request, { ...c.env, isClosing: c.var.isClosing }));
    };
}

// Pi can resend an HTTP request after a lost response. Keep only recent IDs,
// never tool arguments, secret values or results. Revocation releases the scope.
const recent = new WeakMap<BridgeScope, Set<string>>();

function admit(c: HttpContext, services: ApiServices, id: string | number) {
  const client = c.req.header('x-matato-pi-client');
  if (!client) return String(id);
  if (!/^[a-f0-9-]{36}$/.test(client)) return;

  const scope = services.bridge.scope(c.req.header('authorization'))!;
  const key = `${client}:${id}`;
  const calls = recent.get(scope) ?? new Set<string>();
  if (key.length > 200 || calls.has(key)) return;

  calls.add(key);
  if (calls.size > 1024) calls.delete(calls.values().next().value!);
  recent.set(scope, calls);
  return key;
}

function createServer(
  c: HttpContext,
  services: ApiServices,
  dispatch: ReturnType<typeof actionDispatch>,
) {
  const server = new Server(
    { name: 'matato-pi', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: catalog }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { requestId }) => {
    const tool = tools.find(({ name }) => name === params.name);
    if (!tool) return message('Unknown tool.', true);
    const args = params.arguments ?? {};
    if (!Value.Check(tool.parameters, args)) return message('Invalid tool arguments.', true);

    try {
      const { session_id: sessionId, agent_id: agentId } = authorize(c, services);
      const signal = c.req.raw.signal;
      signal.throwIfAborted();
      const key = admit(c, services, requestId);
      if (!key)
        return message(
          'Invalid or repeated call ID. Verify the previous outcome before retrying.',
          true,
        );

      const token = c.req.header('authorization')!.slice('Bearer '.length);
      const redact = (text: string) =>
        text.replaceAll(token, '[redacted]').replaceAll(sessionId, '[redacted]');
      const result = await tool.execute(args as JsonObject, {
        redact,
        paths: services.paths,
        agentId,
        sessionId,
        signal,
        requestId: key,
        request: dispatch(c, sessionId),
      });
      for (const item of result.content) {
        if (item.type === 'text') item.text = redact(item.text);
      }
      return result;
    } catch {
      return message(
        'Tool failed. No retry was made. Check the current state before retrying.',
        true,
      );
    }
  });
  return server;
}

/** Each POST has an independent transport. Only the authenticated worker owns session state. */
export function registerMcp(app: HttpApp, services: ApiServices, actions: HttpApp) {
  const dispatch = actionDispatch(actions);
  const path = '/api/internal/mcp';
  app.post(path, httpOnly, noStore, async (c) => {
    authorize(c, services);
    const parsedBody = await readBody(c);
    if (c.var.isClosing()) throw new ApiError(503, 'Application is closing');
    authorize(c, services);
    const server = createServer(c, services, dispatch);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    try {
      await server.connect(transport);
      const response = await transport.handleRequest(c.req.raw, { parsedBody });
      // The SDK returns its own Response. Merge Hono's security and no-store headers.
      return c.newResponse(response.body, response);
    } finally {
      await server.close();
    }
  });
  app.all(path, (c) => c.body(null, 405, { Allow: 'POST' }));
}
