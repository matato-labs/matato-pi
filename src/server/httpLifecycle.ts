import { getRequestListener, type HttpBindings } from '@hono/node-server';
import { Hono, type Context } from 'hono';
import { createServer } from 'node:http';

import { attachWebSockets, type AcceptSocket } from './webSocketTransport.ts';

import { invalidTarget, requestPath } from './requestTarget.ts';

export type ServerEnv = {
  Bindings: HttpBindings & { acceptSocket?: AcceptSocket };
  Variables: { isClosing: () => boolean };
};
export type HttpApp = Hono<ServerEnv>;
export type HttpContext = Context<ServerEnv>;

/** Own the loopback listener, upgraded sockets and admitted HTTP handlers together. */
export function createHttpServer() {
  const app = new Hono<ServerEnv>({ getPath: requestPath });
  const active = new Set<Promise<void>>();
  let closing = false;
  let starting: Promise<void> | undefined;

  app.use(async (c, next) => {
    if (closing) return c.json({ error: 'Application is closing' }, 503);
    const invalid = invalidTarget(c);
    if (invalid) return invalid;
    c.set('isClosing', () => closing);
    const work = next();
    active.add(work);
    try {
      await work;
      if (c.res.headers.get('content-type') === 'application/json') {
        c.res.headers.set('content-type', 'application/json; charset=utf-8');
        if (c.req.method === 'HEAD')
          c.res.headers.set('content-length', String((await c.res.arrayBuffer()).byteLength));
      }
    } finally {
      active.delete(work);
    }
  });

  const listener = createServer(
    { requestTimeout: 30_000, keepAliveTimeout: 72_000 },
    getRequestListener(app.fetch, { overrideGlobalObjects: false }),
  );

  const websocketServer = attachWebSockets(listener, app);
  return {
    app,
    websocketServer,
    async listen(port: number) {
      starting = new Promise<void>((resolve, reject) => {
        listener.once('error', reject);
        listener.listen(port, '127.0.0.1', () => {
          listener.off('error', reject);
          resolve();
        });
      });
      await starting;
      const address = listener.address();
      if (!address || typeof address === 'string') throw new Error('Expected loopback address');
      return `http://127.0.0.1:${address.port}`;
    },
    async close() {
      closing = true;
      await starting?.catch(() => {});
      const stopped = listener.listening
        ? new Promise<void>((resolve, reject) => {
            listener.close((error) => (error ? reject(error) : resolve()));
          })
        : Promise.resolve();
      websocketServer.close();
      listener.closeAllConnections();
      await stopped;
      await Promise.all(active);
    },
  };
}
