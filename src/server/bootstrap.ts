import packageInfo from '../../package.json' with { type: 'json' };

import { statSync } from 'node:fs';
import { matchedRoutes } from 'hono/route';

import { registerPages } from './pages.ts';

import lockfile from 'proper-lockfile';

import { applicationPaths } from './paths.ts';
import { createBridge, protectLocalServer, validateExternalOrigin } from './security.ts';
import { createOperations } from './operations.ts';
import { createRuntime, type RuntimeOptions } from './runtime.ts';
import { registerApi } from './api/index.ts';
import { createHttpServer } from './httpLifecycle.ts';

export interface ApplicationOptions {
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

async function bootApplication(
  options: ApplicationOptions,
  cancellation: AbortController,
  own: (close: () => Promise<void>) => void,
) {
  cancellation.signal.throwIfAborted();
  const paths = applicationPaths(options);
  const release = await lockfile.lock(paths.data, { stale: 120_000, update: 10_000, retries: 0 });
  let operations: ReturnType<typeof createOperations> | undefined;
  let http: ReturnType<typeof createHttpServer> | undefined;
  let url = '';
  let runtime: ReturnType<typeof createRuntime> | undefined;
  let closing: Promise<void> | undefined;
  let keepAlive: ReturnType<typeof setInterval> | undefined;

  async function shutdown() {
    cancellation.abort();
    // Keep ownership alive until cleanup succeeds.
    keepAlive ??= setInterval(() => {}, 60_000);
    const ingressClosed = http?.close() ?? Promise.resolve();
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
    const logging = createOperations(paths.data, options.telemetryEndpoint);
    operations = logging;
    http = createHttpServer();
    const { app } = http;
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

    app.use(async (c, next) => {
      const start = performance.now();
      const route = matchedRoutes(c).at(-1)?.path;
      c.env.outgoing.once('finish', () =>
        logging.request(
          `${c.req.method} ${!route || route === '/*' ? 'not-found' : route}`,
          c.env.outgoing.statusCode,
          performance.now() - start,
        ),
      );
      await next();
    });
    protectLocalServer(app, options.externalOrigin);

    registerApi(app, {
      ...services,
      workspace: paths.workspace,
      diagnostics: {
        snapshot: () => diagnostics(services, logging, paths.database),
        reportError: logging.reportError,
      },
    });
    cancellation.signal.throwIfAborted();
    registerPages(app, paths.ui);
    cancellation.signal.throwIfAborted();
    url = await http.listen(options.port ?? 4000);
    cancellation.signal.throwIfAborted();
    if (options.startWorkers !== false) await runtime.start(cancellation.signal);
    cancellation.signal.throwIfAborted();
    logging.log('info', `Matato Pi started at ${url}`);

    return { url, close, services, server: http };
  } catch (error) {
    await close();
    throw error;
  }
}
