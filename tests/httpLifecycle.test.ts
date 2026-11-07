import Fastify from 'fastify';

import { PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';

import { afterEach, expect, it, vi } from 'vitest';

import { trackHttpHandlers } from '../src/server/httpLifecycle.ts';
import { deferred } from './channelsFixture.ts';

const servers: Array<ReturnType<typeof Fastify>> = [];

afterEach(async () => {
  for (const app of servers.splice(0)) await app.close();
});

function server() {
  const app = Fastify({ forceCloseConnections: true });

  servers.push(app);

  const fence = trackHttpHandlers(app);

  return { app, fence };
}

it('onResponse is not handler completion: close drains asynchronous work after the response was sent', async () => {
  const { app, fence } = server();
  const gate = deferred<void>();
  const responseSent = deferred<void>();
  let completed = false;

  app.addHook('onResponse', async () => {
    responseSent.resolve();
  });
  app.get('/', async (_request, reply) => {
    reply.send({ accepted: true });
    await gate.promise;
    completed = true;
  });

  const url = await app.listen({ host: '127.0.0.1', port: 0 });

  await (await fetch(url)).text();
  await responseSent.promise;
  fence();

  let closed = false;
  const closing = app.close().then(() => {
    closed = true;
  });

  try {
    await setImmediate();

    expect(closed).toBe(false);
    expect(completed).toBe(false);
  } finally {
    gate.resolve();
    await closing;
  }

  expect(completed).toBe(true);
});

it('a disconnected client cannot release ownership of its still-running handler', async () => {
  const { app, fence } = server();
  const gate = deferred<void>();
  const entered = deferred<void>();
  let completed = false;

  app.get('/', async () => {
    entered.resolve();
    await gate.promise;
    completed = true;

    return { completed };
  });

  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  const abort = new AbortController();
  const request = expect(fetch(url, { signal: abort.signal })).rejects.toThrow();

  await entered.promise;
  abort.abort();
  await request;
  fence();

  let closed = false;
  const closing = app.close().then(() => {
    closed = true;
  });

  try {
    await setImmediate();

    expect(closed).toBe(false);
  } finally {
    gate.resolve();
    await closing;
  }

  expect(completed).toBe(true);
});

it('a body admitted before the shutdown fence cannot start validation or handler work afterward', async () => {
  const { app, fence } = server();
  const entered = deferred<void>();
  const body = new PassThrough();
  const handler = vi.fn(async () => ({ unexpected: true }));
  const validation = vi.fn(async () => {});

  app.addHook('onRequest', async () => {
    entered.resolve();
  });
  app.post('/', { preValidation: validation }, handler);

  const request = app.inject({
    method: 'POST',
    url: '/',
    headers: { 'content-type': 'application/json' },
    payload: body,
  });

  await entered.promise;
  fence();
  body.end('{"message":"late"}');

  expect((await request).statusCode).toBe(503);
  expect(validation).not.toHaveBeenCalled();
  expect(handler).not.toHaveBeenCalled();
});

it('a pre-handler wait cannot admit a route handler after the fence', async () => {
  const { app, fence } = server();
  const entered = deferred<void>();
  const gate = deferred<void>();
  const handler = vi.fn(async () => ({ unexpected: true }));

  app.get(
    '/',
    {
      preHandler: async () => {
        entered.resolve();
        await gate.promise;
      },
    },
    handler,
  );

  const request = app.inject({ url: '/' });

  await entered.promise;
  fence();
  gate.resolve();

  expect((await request).statusCode).toBe(503);
  expect(handler).not.toHaveBeenCalled();
});
