import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';

import type { BrowserViewer } from '../../domain/browser/index.ts';
import type {
  BrowserClientMessage,
  BrowserRuntimeScope,
  BrowserServerMessage,
} from '../../shared/browser.ts';
import type { ApiServices } from './index.ts';
import { ApiError } from './errors.ts';
import { parseBrowserMessage } from './browserValidation.ts';

type BrowserRequest = { Params: { id: string } };
type BrowserServices = Pick<ApiServices, 'browser' | 'browserOrigin'> & {
  sessions: Pick<ApiServices['sessions'], 'get' | 'stop'>;
};
const empty = { type: 'object', properties: {}, additionalProperties: false };
const schema = {
  params: {
    type: 'object',
    properties: { id: { type: 'string', minLength: 1, maxLength: 128 } },
    required: ['id'],
  },
  querystring: empty,
};

function required(request: FastifyRequest<BrowserRequest>, services: BrowserServices): void {
  const session = services.sessions.get(request.params.id);
  if (!session || session.archived_at) throw new ApiError(404, 'Session not found');
}

function viewerSender(socket: WebSocket, close: (code: number) => void) {
  return (message: BrowserServerMessage): boolean => {
    if (socket.readyState !== socket.OPEN) return false;
    if (message.type === 'frame' && socket.bufferedAmount > 500_000) return false;
    const body = JSON.stringify(message);
    if (socket.bufferedAmount + Buffer.byteLength(body) > 1_000_000) {
      if (message.type !== 'frame') close(1008);
      return false;
    }
    socket.send(body);
    return true;
  };
}

function socketViewer(socket: WebSocket, sessionId: string, services: BrowserServices): void {
  let viewer: BrowserViewer | undefined;
  let busy = false;
  let ended = false;
  const pending: Array<Exclude<BrowserClientMessage, { type: 'admit' }>> = [];
  let window = Date.now();
  let received = 0;
  const send = viewerSender(socket, (code) => close(code));
  const timer = setTimeout(() => close(1008), 3000).unref();
  const disconnect = () => {
    if (ended) return;
    ended = true;
    pending.length = 0;
    clearTimeout(timer);
    if (viewer) void services.browser.disconnect(viewer).catch(() => {});
  };
  const close = (code: number) => {
    disconnect();
    socket.close(code);
  };
  const drain = () => {
    if (socket.readyState !== socket.OPEN) disconnect();
    if (busy || ended || !viewer) return;
    const message = pending.shift();
    if (!message) return;
    busy = true;
    void services.browser
      .message(viewer, message)
      .catch(() => {
        send({ type: 'error', code: 'control_unavailable' });
      })
      .finally(() => {
        busy = false;
        drain();
      });
  };

  const admit = (message: BrowserClientMessage) => {
    if (message.type !== 'admit') {
      close(1008);
      return;
    }
    try {
      viewer = services.browser.connect(sessionId, message.token, send, () => close(1001));
      clearTimeout(timer);
    } catch {
      close(1008);
    }
  };

  const dispatch = (message: BrowserClientMessage) => {
    if (!viewer) return admit(message);
    if (message.type === 'admit') {
      close(1008);
      return;
    }
    // Hiding revokes input immediately, even while an earlier operation drains.
    if (message.type === 'visible') {
      if (!message.visible) pending.length = 0;
      void services.browser
        .message(viewer, message)
        .catch(() => send({ type: 'error', code: 'control_unavailable' }));
      return;
    }
    if (message.type === 'displayed' && pending.at(-1)?.type === 'displayed') {
      pending[pending.length - 1] = message;
      return;
    }
    // Execute each command once in wire order. Disconnect discards unstarted input.
    if (pending.length >= 16) {
      close(1008);
      return;
    }
    pending.push(message);
    drain();
  };

  socket.on('close', disconnect);
  socket.on('error', disconnect);
  socket.on('message', (data, binary) => {
    if (ended) return;
    if (Date.now() - window >= 1000) {
      window = Date.now();
      received = 0;
    }
    if (binary || !(data instanceof Buffer) || data.length > 16_384 || ++received > 120) {
      close(1008);
      return;
    }
    let message;
    try {
      message = parseBrowserMessage(data.toString());
    } catch {
      send({ type: 'error', code: 'invalid_message' });
      close(1008);
      return;
    }
    dispatch(message);
  });
}

export function registerBrowser(app: FastifyInstance, services: BrowserServices): void {
  app.get('/api/ui/browser/status', { schema: { querystring: empty } }, async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return {
      sessions: services.browser.browsingSessions().filter((id) => {
        const session = services.sessions.get(id);
        return session && !session.archived_at;
      }),
    };
  });

  const path = '/api/ui/sessions/:id/browser';
  app.get<BrowserRequest>(path, { schema }, async (request, reply) => {
    required(request, services);
    reply.header('Cache-Control', 'no-store');
    return services.browser.inspect(request.params.id);
  });
  app.post<BrowserRequest>(
    `${path}/admission`,
    { schema: { ...schema, body: empty }, bodyLimit: 128 },
    async (request, reply) => {
      required(request, services);
      reply.header('Cache-Control', 'no-store');
      try {
        return services.browser.admission(request.params.id);
      } catch {
        throw new ApiError(409, 'Browser unavailable');
      }
    },
  );
  app.post<BrowserRequest & { Body: BrowserRuntimeScope }>(
    `${path}/end`,
    {
      schema: {
        ...schema,
        body: {
          type: 'object',
          additionalProperties: false,
          properties: {
            generation: { type: 'string', minLength: 1, maxLength: 128 },
            browserId: { type: 'string', minLength: 1, maxLength: 128 },
          },
          required: ['generation', 'browserId'],
        },
      },
      bodyLimit: 512,
    },
    async (request, reply) => {
      required(request, services);
      try {
        services.browser.assertRuntime(
          request.params.id,
          request.body.generation,
          request.body.browserId,
        );
      } catch {
        throw new ApiError(409, 'Browser runtime changed; no runtime ended');
      }
      await services.sessions.stop(request.params.id);
      return reply.header('Cache-Control', 'no-store').code(204).send();
    },
  );
  app.get<BrowserRequest>(
    `${path}/view`,
    {
      websocket: true,
      schema,
      preValidation: async (request) => {
        required(request, services);
        const origin = request.headers.origin;
        if (
          !origin ||
          (origin !== `http://${request.headers.host}` && origin !== services.browserOrigin)
        )
          throw new ApiError(403, 'Invalid Origin');
      },
    },
    (socket, request) => socketViewer(socket, request.params.id, services),
  );
}
