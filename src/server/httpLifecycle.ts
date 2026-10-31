import type { FastifyInstance } from 'fastify';

/**
 * Track admitted handlers so server shutdown waits for their actual completion.
 * @param app - Server whose routes and close lifecycle must be tracked.
 * @returns An idempotent fence that rejects new work with HTTP 503 and returns nothing.
 */
export function trackHttpHandlers(app: FastifyInstance) {
  let closing = false;
  const active = new Set<Promise<void>>();
  /**
   * Stop admitting requests while existing handlers finish.
   * @returns Nothing.
   */
  const fence = () => {
    closing = true;
  };
  app.addHook('preClose', async () => {
    fence();
  });
  app.addHook('onRequest', async (_request, reply) => {
    if (closing) return reply.code(503).send({ error: 'Application is closing' });
  });
  app.addHook('preValidation', async (_request, reply) => {
    if (closing) return reply.code(503).send({ error: 'Application is closing' });
  });
  app.addHook('onRoute', (route) => {
    const handler = route.handler;
    route.handler = async function (request, reply) {
      if (closing) return reply.code(503).send({ error: 'Application is closing' });
      let done = () => {};
      const completed = new Promise<void>((resolve) => {
        done = resolve;
      });
      active.add(completed);
      try {
        return await handler.call(this, request, reply);
      } finally {
        active.delete(completed);
        done();
      }
    };
  });
  app.addHook('onClose', async () => {
    // Socket closure/onResponse may precede completion of the actual admitted handler.
    while (active.size) await Promise.all(active);
  });
  return fence;
}
