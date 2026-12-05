import type { HttpApp } from '../httpLifecycle.ts';
import { guard, validate } from './input.ts';
import { openSocket } from './socket.ts';
import type { WebSocket } from 'ws';

import { BrowserStartupError, type BrowserViewer } from '../../domain/browser/index.ts';
import { webLink } from '../../shared/browser.ts';
import type {
  BrowserClientMessage,
  BrowserRuntimeScope,
  BrowserServerMessage,
} from '../../shared/browser.ts';
import type { ApiServices } from './index.ts';
import { ApiError } from './errors.ts';
import { parseBrowserMessage } from './browserValidation.ts';

const path = '/api/ui/sessions/:id/browser';
type BrowserServices = Pick<ApiServices, 'browser' | 'browserOrigin'> & {
  sessions: Pick<ApiServices['sessions'], 'get' | 'open' | 'stop'>;
};
const empty = { type: 'object', properties: {}, additionalProperties: false };
const schema = {
  params: {
    type: 'object',
    properties: { id: { type: 'string', minLength: 1, maxLength: 128 } },
    required: ['id'],
  },
  query: empty,
};

function required(id: string, services: BrowserServices): void {
  const session = services.sessions.get(id);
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
        send({ type: 'error', code: 'action_unavailable' });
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
        .catch(() => send({ type: 'error', code: 'action_unavailable' }));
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

const runtimeProperties = {
  generation: { type: 'string', minLength: 1, maxLength: 128 },
  browserId: { type: 'string', minLength: 1, maxLength: 128 },
};

function registerTabs(app: HttpApp, services: BrowserServices): void {
  app.post(
    `${path}/open`,
    validate<{ url: string }>(
      {
        ...schema,
        body: {
          ...empty,
          properties: { url: { type: 'string', maxLength: 8192 } },
          required: ['url'],
        },
      },
      { limit: 16_384 },
    ),
    async (c) => {
      required(c.req.param('id'), services);
      const url = webLink(c.req.valid('json').url);
      if (!url) throw new ApiError(400, 'Use an HTTP or HTTPS link without credentials');
      c.header('Cache-Control', 'no-store');
      try {
        await services.sessions.open(c.req.param('id'));
        return c.json({ targetId: await services.browser.openLink(c.req.param('id'), url) });
      } catch (error) {
        if (error instanceof BrowserStartupError) throw new ApiError(409, error.message);
        throw new ApiError(409, 'Could not open the link in the shared browser');
      }
    },
  );

  app.post(
    `${path}/close-tab`,
    validate<BrowserRuntimeScope & { targetId: string }>(
      {
        ...schema,
        body: {
          ...empty,
          properties: {
            ...runtimeProperties,
            targetId: { type: 'string', minLength: 1, maxLength: 128 },
          },
          required: ['generation', 'browserId', 'targetId'],
        },
      },
      { limit: 1024 },
    ),
    async (c) => {
      required(c.req.param('id'), services);
      try {
        await services.browser.closeTab(
          c.req.param('id'),
          c.req.valid('json'),
          c.req.valid('json').targetId,
        );
      } catch {
        throw new ApiError(409, 'Could not close the shared browser tab');
      }
      return c.body(null, 204);
    },
  );
}

export function registerBrowser(app: HttpApp, services: BrowserServices): void {
  app.get('/api/ui/browser/status', validate({ query: empty }), (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({
      sessions: services.browser.browsingSessions().filter((id) => {
        const session = services.sessions.get(id);
        return session && !session.archived_at;
      }),
    });
  });

  app.get(path, validate(schema), async (c) => {
    required(c.req.param('id'), services);
    c.header('Cache-Control', 'no-store');
    return c.json(await services.browser.inspect(c.req.param('id')));
  });
  registerTabs(app, services);
  app.post(`${path}/admission`, validate({ ...schema, body: empty }, { limit: 128 }), (c) => {
    required(c.req.param('id'), services);
    c.header('Cache-Control', 'no-store');
    try {
      return c.json(services.browser.admission(c.req.param('id')));
    } catch {
      throw new ApiError(409, 'Browser unavailable');
    }
  });
  app.post(
    `${path}/end`,
    validate<BrowserRuntimeScope>(
      {
        ...schema,
        body: {
          type: 'object',
          additionalProperties: false,
          properties: runtimeProperties,
          required: ['generation', 'browserId'],
        },
      },
      { limit: 512 },
    ),
    async (c) => {
      required(c.req.param('id'), services);
      try {
        services.browser.assertRuntime(
          c.req.param('id'),
          c.req.valid('json').generation,
          c.req.valid('json').browserId,
        );
      } catch {
        throw new ApiError(409, 'Browser runtime changed; no runtime ended');
      }
      await services.sessions.stop(c.req.param('id'));
      c.header('Cache-Control', 'no-store');
      return c.body(null, 204);
    },
  );
  app.get(
    `${path}/view`,
    guard((c) => {
      required(c.req.param('id')!, services);
      const origin = c.req.header('origin');
      if (
        !origin ||
        (origin !== `http://${c.req.header('host')}` && origin !== services.browserOrigin)
      )
        throw new ApiError(403, 'Invalid Origin');
    }),
    validate(schema, { websocket: true }),
    (c) => openSocket(c, (socket) => socketViewer(socket, c.req.param('id'), services)),
  );
}
