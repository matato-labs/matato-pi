import packageInfo from '../../package.json' with { type: 'json' };

import Fastify, { type FastifyInstance } from 'fastify';
import staticFiles from '@fastify/static';

import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

import lockfile from 'proper-lockfile';

import { checkContainerStorage } from './containerProfile.ts';
import { applicationPaths, dataRoot } from './paths.ts';
import { createBridge, protectLocalServer, validateExternalOrigin } from './security.ts';
import { createOperations } from './operations.ts';
import { createRuntime, type RuntimeOptions } from './runtime.ts';
import { registerApi } from './api/index.ts';
import { trackHttpHandlers } from './httpLifecycle.ts';

export interface ApplicationOptions {
  container?: boolean;
  port?: number;
  externalOrigin?: string;
  dataDirectory?: string;
  sessionDirectory?: string;
  uiDirectory?: string;
  startWorkers?: boolean;
  pi?: RuntimeOptions['pi'];
  providers?: RuntimeOptions['providers'];
  secretStore?: RuntimeOptions['secretStore'];
  telemetryEndpoint?: string;
}

async function registerPages(app: FastifyInstance, directory: string) {
  if (!existsSync(join(directory, 'index.html')))
    throw new Error('Workspace UI missing. Rebuild the server image from the Dockerfile.');
  await app.register(staticFiles, { root: directory, index: false, wildcard: false });
  for (const page of [
    '/',
    '/settings',
    '/settings/channels',
    '/agents',
    '/agents/new',
    '/agents/:id/edit',
    '/sessions/:id',
    '/dashboard',
  ]) {
    app.get(page, (_request, reply) => reply.sendFile('index.html', { cacheControl: false }));
  }
  app.setNotFoundHandler((request, reply) => {
    reply.header('Cache-Control', 'no-store').header('Vary', 'Accept');
    const path = request.url.split('?')[0] ?? '/';
    const browserPage = request.method === 'GET' && request.headers.accept?.includes('text/html');
    const servicePath = /^\/(api|internal|assets)(\/|$)/.test(path);
    if (browserPage && !servicePath)
      return reply.code(404).sendFile('index.html', { cacheControl: false });

    return reply.code(404).send({
      message: `Route ${request.method}:${request.url} not found`,
      error: 'Not Found',
      statusCode: 404,
    });
  });
}

function diagnostics(
  runtime: ReturnType<typeof createRuntime>,
  operations: ReturnType<typeof createOperations>,
  databasePath: string,
) {
  const sessions = runtime.sessions.list();
  const active = sessions.filter((session) =>
    ['starting', 'working', 'waiting_for_input', 'retrying', 'compacting'].includes(session.status),
  ).length;
  return {
    status: 'running',
    version: packageInfo.version,
    ...operations.snapshot(),
    sessions: { total: sessions.length, active },
    database: { status: 'connected', size_bytes: statSync(databasePath).size },
    workers: [
      { name: 'Pi runtimes', state: 'running', pending: active },
      { name: 'Automations', state: 'running', pending: runtime.scheduler.names().length },
      {
        name: 'Channels',
        state: 'running',
        pending: runtime.channels.listConnections().filter((connection) => connection.enabled)
          .length,
      },
      { name: 'Bot messages', state: 'running' },
    ],
  };
}

/**
 * Create a cancellable application owner without acquiring resources yet.
 * @param options - Listener, storage, worker, native credential, and telemetry settings.
 * @returns Startup and retryable shutdown operations sharing one resource owner.
 */
export function createApplication(options: ApplicationOptions = {}) {
  validateExternalOrigin(options.externalOrigin);
  const cancellation = new AbortController();
  let ownerClose: (() => Promise<void>) | undefined;
  let starting: ReturnType<typeof bootApplication> | undefined;

  return {
    /**
     * Acquire the data lock and start the local server once.
     * @returns The shared startup promise with URL, services, server, and close operation.
     * @throws Rejects on cancellation, lock conflict, setup failure, or worker startup failure.
     */
    start() {
      return (starting ??= bootApplication(options, cancellation, (close) => {
        ownerClose = close;
      }));
    },

    /**
     * Cancel startup and close owned resources after ingress is fenced.
     * @returns Completion of shutdown, or nothing when startup never acquired ownership.
     * @throws Rejects when cleanup fails; ownership is retained for a retry.
     */
    async close() {
      cancellation.abort();
      // Acquisition may still be pending; cancellation prevents it from starting any services.
      if (!ownerClose) await starting?.catch(() => {});
      await ownerClose?.();
    },
  };
}

/**
 * Create an application owner and begin startup immediately.
 * @param options - Listener, directories, workers, native credential, and telemetry settings.
 * @returns The running backend and its close operation.
 * @throws Rejects on cancellation, lock conflict, setup failure, or worker startup failure.
 */
export function startApplication(options: ApplicationOptions = {}) {
  return createApplication(options).start();
}

function registerRequests(
  app: FastifyInstance,
  services: ReturnType<typeof createRuntime>,
  paths: ReturnType<typeof applicationPaths>,
  logging: ReturnType<typeof createOperations>,
) {
  app.addHook('onResponse', async (request, reply) => {
    logging.request(
      `${request.method} ${request.routeOptions.url ?? 'not-found'}`,
      reply.statusCode,
      reply.elapsedTime,
    );
  });

  return registerApi(app, {
    ...services,
    workspace: paths.workspace,
    diagnostics: {
      snapshot: () => diagnostics(services, logging, paths.database),
      reportError: logging.reportError,
    },
  });
}

function registerReadiness(app: FastifyInstance, signal: AbortSignal) {
  let started = false;
  app.get('/api/ready', (_request, reply) => {
    const ready = started && !signal.aborted;
    return reply
      .header('Cache-Control', 'no-store')
      .code(ready ? 200 : 503)
      .send({ product: 'matato-pi', protocol: 1, ready });
  });
  return () => {
    started = true;
  };
}

async function bootApplication(
  options: ApplicationOptions,
  cancellation: AbortController,
  own: (close: () => Promise<void>) => void,
) {
  cancellation.signal.throwIfAborted();
  const data = dataRoot(options.dataDirectory);
  const release = await lockfile.lock(data, {
    lockfilePath: options.container ? join(data, '.server.lock') : undefined,
    stale: 120_000,
    update: 10_000,
    retries: 0,
  });
  let operations: ReturnType<typeof createOperations> | undefined;
  let app: FastifyInstance | undefined;
  let fenceIngress = () => {};
  let url = '';
  let runtime: ReturnType<typeof createRuntime> | undefined;
  let closing: Promise<void> | undefined;
  let keepAlive: ReturnType<typeof setInterval> | undefined;

  async function shutdown() {
    cancellation.abort();
    // Keep ownership alive until cleanup succeeds.
    keepAlive ??= setInterval(() => {}, 60_000);
    fenceIngress();
    const ingressClosed = app?.close() ?? Promise.resolve();
    await (runtime?.close(ingressClosed) ?? ingressClosed);
    await operations?.close();
    await release();
    clearInterval(keepAlive);
  }
  /**
   * Fence ingress and release owned resources only after worker termination is confirmed.
   * @returns Shared cleanup completion; failed cleanup can be retried.
   * @throws Rejects on unconfirmed worker termination or resource cleanup failure.
   */
  const close = () =>
    (closing ??= shutdown().catch((error) => {
      closing = undefined;
      throw error;
    }));

  own(close);

  try {
    cancellation.signal.throwIfAborted();
    const paths = applicationPaths(options, data);
    const logging = createOperations(paths.data, options.telemetryEndpoint);
    operations = logging;
    if (options.container) checkContainerStorage(paths);
    app = Fastify({
      logger: false,
      bodyLimit: 16_777_216,
      routerOptions: { maxParamLength: 16_384 },
      forceCloseConnections: true,
      requestTimeout: 30_000,
    });
    fenceIngress = trackHttpHandlers(app);
    runtime = createRuntime({
      paths,
      bridge: createBridge(),
      baseUrl: () => url,
      externalOrigin: options.externalOrigin,
      onError: logging.reportError,
      onQuery: logging.recordQuery,
      pi: options.pi,
      providers: options.providers,
      secretStore: options.secretStore,
    });
    const services = runtime;

    protectLocalServer(app, options.externalOrigin);
    const setReady = registerReadiness(app, cancellation.signal);
    await registerRequests(app, services, paths, logging);
    cancellation.signal.throwIfAborted();
    await registerPages(app, paths.ui);
    cancellation.signal.throwIfAborted();
    const address = await app.listen({
      host: options.container ? '0.0.0.0' : '127.0.0.1',
      port: options.port ?? 4000,
    });
    // Workers call back through the protected loopback origin, never the Docker bind address.
    url = `http://127.0.0.1:${new URL(address).port || '80'}`;
    cancellation.signal.throwIfAborted();
    if (options.startWorkers !== false) await runtime.start(cancellation.signal);
    cancellation.signal.throwIfAborted();
    setReady();
    logging.log('info', `Matato Pi started at ${url}`);

    return { url, close, services, server: app };
  } catch (error) {
    await close();
    throw error;
  }
}
