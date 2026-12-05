import { getRequestListener } from '@hono/node-server';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import { ServerResponse, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';

import type { MiddlewareHandler } from 'hono';
import type { HttpApp, ServerEnv } from './httpLifecycle.ts';

export type AcceptSocket = (connect: (socket: WebSocket) => void) => Response;

/** A valid upgrade on an HTTP-only route closes without running its business handler. */
export const httpOnly: MiddlewareHandler<ServerEnv> = async (c, next) => {
  if (c.env.acceptSocket) return c.env.acceptSocket((socket) => socket.close());
  await next();
};

/** Dispatch upgrades through the same Hono routes. Rejections are ordinary HTTP responses,
 * including their JSON body. On success, attach listeners before releasing the first frame. */
export function attachWebSockets(listener: Server, app: HttpApp) {
  const server = new WebSocketServer({ noServer: true, maxPayload: 16_384 });
  const pending = new Set<Duplex>();
  listener.on('upgrade', (incoming, socket, head) => {
    pending.add(socket);
    socket.once('close', () => pending.delete(socket));
    const onError = () => socket.destroy();
    socket.on('error', onError);
    const outgoing = new ServerResponse(incoming);
    outgoing.assignSocket(incoming.socket);
    outgoing.shouldKeepAlive = false;
    outgoing.once('finish', () => socket.end());

    const acceptSocket: AcceptSocket = (connect) => {
      socket.off('error', onError);
      server.handleUpgrade(incoming, socket, head, (client) => {
        pending.delete(socket);
        client.on('error', () => client.terminate());
        try {
          connect(client);
        } catch {
          client.terminate();
        }
      });
      return RESPONSE_ALREADY_SENT;
    };
    const dispatch = getRequestListener(
      (request) => app.fetch(request, { incoming, outgoing, acceptSocket }),
      { overrideGlobalObjects: false },
    );
    void dispatch(incoming, outgoing).catch(onError);
  });
  listener.once('close', () => server.close());
  return {
    clients: server.clients,
    close() {
      for (const socket of pending) socket.destroy();
      for (const client of server.clients) client.close();
    },
  };
}
