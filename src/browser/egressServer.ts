import { chmod, lstat, realpath } from 'node:fs/promises';
import {
  Agent,
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { dirname, isAbsolute, resolve } from 'node:path';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';

import type { EgressGateway, EgressGatewayOptions, EgressLimits } from './egress.ts';
import {
  ingressAddresses,
  resolveTarget,
  withDeadline,
  type EgressNetwork,
  type TargetResolutionContext,
} from './egressNetwork.ts';
import { canonicalHost, forwardHeaders, parseTarget, type EgressTarget } from './egressPolicy.ts';

const defaultLimits: EgressLimits = {
  maxClients: 32,
  dnsTimeoutMs: 3000,
  connectTimeoutMs: 5000,
  headerTimeoutMs: 10000,
  idleTimeoutMs: 30000,
  lifetimeMs: 300000,
};

interface Client {
  socket: Socket;
  controller: AbortController;
  headerTimer: NodeJS.Timeout;
  used: boolean;
  upstream?: Socket;
}

interface GatewayContext extends TargetResolutionContext {
  limits: EgressLimits;
}

function limitsFor(options: EgressGatewayOptions): EgressLimits {
  const limits = { ...defaultLimits, ...options.limits };
  for (const key of Object.keys(defaultLimits) as Array<keyof EgressLimits>) {
    if (!Number.isSafeInteger(limits[key]) || limits[key] < 1 || limits[key] > defaultLimits[key])
      throw new Error(`Invalid egress limit: ${key}`);
  }
  return limits;
}

async function validateDirectory(socketPath: string): Promise<void> {
  if (
    !isAbsolute(socketPath) ||
    resolve(socketPath) !== socketPath ||
    Buffer.byteLength(socketPath) > 100
  )
    throw new Error('Invalid Unix socket path');
  const directory = dirname(socketPath);
  const stat = await lstat(directory);
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o7777) !== 0o700 ||
    (await realpath(directory)) !== directory
  )
    throw new Error('Egress socket parent must be a real owned mode-700 directory');
  await requireUnusedSocketPath(socketPath);
}

async function requireUnusedSocketPath(socketPath: string): Promise<void> {
  // Never unlink a pre-existing path, including stale sockets or symlinks.
  try {
    await lstat(socketPath);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error('Egress socket path already exists');
}

function trackClient(socket: Socket, clients: Map<Duplex, Client>, limits: EgressLimits): void {
  const controller = new AbortController();
  const headerTimer = setTimeout(() => socket.destroy(), limits.headerTimeoutMs);
  const lifetime = setTimeout(() => socket.destroy(), limits.lifetimeMs);
  const client: Client = { socket, controller, headerTimer, used: false };
  clients.set(socket, client);
  socket.setTimeout(limits.idleTimeoutMs, () => socket.destroy());
  socket.on('error', () => socket.destroy());
  socket.once('close', () => {
    clearTimeout(headerTimer);
    clearTimeout(lifetime);
    controller.abort();
    client.upstream?.destroy();
    clients.delete(socket);
  });
}

function admit(socket: Duplex, clients: Map<Duplex, Client>): Client | undefined {
  const client = clients.get(socket);
  if (!client || client.used || socket.destroyed) {
    socket.destroy();
    return;
  }
  client.used = true;
  clearTimeout(client.headerTimer);
  return client;
}

async function openUpstream(
  target: EgressTarget,
  client: Client,
  context: GatewayContext,
): Promise<Socket> {
  const { limits, network } = context;
  const address = await withDeadline(limits.dnsTimeoutMs, client.controller.signal, (signal) =>
    resolveTarget(target.hostname, context, signal),
  );
  client.controller.signal.throwIfAborted();
  return withDeadline(
    limits.connectTimeoutMs,
    client.controller.signal,
    (signal) =>
      new Promise<Socket>((accept, reject) => {
        const upstream = network.connect(address, target.port);
        client.upstream = upstream;
        const abort = () => upstream.destroy(new Error('Egress connect cancelled'));
        const connected = () => {
          signal.removeEventListener('abort', abort);
          upstream.removeListener('error', failed);
          accept(upstream);
        };
        const failed = (error: Error) => {
          signal.removeEventListener('abort', abort);
          reject(error);
        };
        upstream.on('error', () => client.socket.destroy());
        upstream.setTimeout(limits.idleTimeoutMs, () => upstream.destroy());
        signal.addEventListener('abort', abort, { once: true });
        upstream.once('error', failed);
        upstream.once('connect', connected);
      }),
  );
}

function rejectResponse(response: ServerResponse): void {
  if (response.destroyed) return;
  response.shouldKeepAlive = false;
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(403, { connection: 'close', 'content-length': '0' });
  response.end();
}

function relayHttp(
  response: ServerResponse,
  target: EgressTarget,
  upstream: Socket,
  headerTimeoutMs: number,
): void {
  const request = response.req;
  const headers = forwardHeaders(request, true);
  headers.host = target.authority;
  const agent = new Agent({ keepAlive: false, maxSockets: 1 });
  agent.createConnection = () => upstream;
  const outgoing = httpRequest({
    method: request.method,
    path: target.path,
    host: target.hostname,
    port: 80,
    agent,
    headers,
    maxHeaderSize: 16384,
  });
  const headerTimer = setTimeout(
    () => outgoing.destroy(new Error('Upstream header deadline')),
    headerTimeoutMs,
  );
  request.socket.once('close', () => {
    clearTimeout(headerTimer);
    outgoing.destroy();
    agent.destroy();
  });
  outgoing.on('error', () => {
    clearTimeout(headerTimer);
    response.destroy();
  });
  outgoing.on('upgrade', (_reply, socket) => socket.destroy());
  outgoing.once('response', (reply) => {
    clearTimeout(headerTimer);
    if (!reply.statusCode || reply.statusCode < 200) {
      reply.destroy();
      response.destroy();
      return;
    }
    response.writeHead(reply.statusCode, forwardHeaders(reply, false));
    reply.on('error', () => response.destroy());
    reply.pipe(response);
  });
  request.on('error', () => outgoing.destroy());
  request.pipe(outgoing);
}

async function handleHttp(
  request: IncomingMessage,
  response: ServerResponse,
  client: Client,
  context: GatewayContext,
): Promise<void> {
  response.shouldKeepAlive = false;
  request.pause();
  request.on('error', () => client.socket.destroy());
  try {
    const target = parseTarget(request, false);
    const upstream = await openUpstream(target, client, context);
    client.controller.signal.throwIfAborted();
    relayHttp(response, target, upstream, context.limits.headerTimeoutMs);
  } catch {
    rejectResponse(response);
  }
}

async function handleTunnel(
  request: IncomingMessage,
  client: Client,
  head: Buffer,
  context: GatewayContext,
): Promise<void> {
  client.socket.pause();
  try {
    const target = parseTarget(request, true);
    const upstream = await openUpstream(target, client, context);
    client.controller.signal.throwIfAborted();
    client.socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head.length) upstream.write(head);
    upstream.once('close', () => {
      if (!upstream.readableEnded) client.socket.destroy();
    });
    client.socket.pipe(upstream);
    upstream.pipe(client.socket);
  } catch {
    if (!client.socket.destroyed)
      client.socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
  }
}

function gatewayServer(context: GatewayContext, clients: Map<Duplex, Client>) {
  const server = createServer(
    { maxHeaderSize: 16384, insecureHTTPParser: false },
    (request, response) => {
      const client = admit(request.socket, clients);
      if (client) void handleHttp(request, response, client, context);
    },
  );
  server.maxRequestsPerSocket = 1;
  server.maxHeadersCount = 0;
  server.headersTimeout = context.limits.headerTimeoutMs;
  server.requestTimeout = Math.max(context.limits.headerTimeoutMs, context.limits.lifetimeMs);
  server.on('connect', (request, socket, head) => {
    const client = admit(socket, clients);
    if (client) void handleTunnel(request, client, head, context);
  });
  server.on('upgrade', (_request, socket) => socket.destroy());
  server.on('checkContinue', (_request, response) => rejectResponse(response));
  server.on('checkExpectation', (_request, response) => rejectResponse(response));
  server.on('clientError', (_error, socket) => socket.destroy());
  return server;
}

async function stopServer(server: Server, clients: Map<Duplex, Client>): Promise<void> {
  const sockets = new Set(
    [...clients.values()].flatMap(({ socket, upstream }) =>
      upstream ? [socket, upstream] : [socket],
    ),
  );
  const closed = [...sockets].map((socket) =>
    socket.closed
      ? Promise.resolve()
      : new Promise<void>((done) => socket.once('close', () => done())),
  );
  const stopped = new Promise<void>((accept, reject) => {
    if (!server.listening) return accept();
    server.close((error) => (error ? reject(error) : accept()));
  });
  for (const client of clients.values()) client.controller.abort();
  for (const socket of sockets) socket.destroy();
  await Promise.all([stopped, ...closed]);
}

// Internal composition seam for deterministic network-boundary tests; not exposed by startEgressGateway.
export async function startGateway(
  options: EgressGatewayOptions,
  network: EgressNetwork,
): Promise<EgressGateway> {
  const limits = limitsFor(options);
  if (
    !Array.isArray(options.deniedHosts) ||
    !options.deniedHosts.length ||
    options.deniedHosts.length > 32
  )
    throw new Error('Matato ingress deny hosts are required');
  const deniedHosts = [...new Set(options.deniedHosts.map(canonicalHost))];
  await validateDirectory(options.socketPath);
  const knownIngress = await withDeadline(
    limits.dnsTimeoutMs,
    new AbortController().signal,
    (signal) => ingressAddresses(deniedHosts, network, signal),
  );
  const context: GatewayContext = { limits, deniedHosts, knownIngress, network };
  const clients = new Map<Duplex, Client>();
  const server = gatewayServer(context, clients);
  let ready = false;
  let closing: Promise<void> | undefined;
  const close = () => {
    ready = false;
    closing ??= stopServer(server, clients);
    return closing;
  };
  server.on('error', () => {
    void close().catch(() => {});
  });
  server.on('connection', (socket) => {
    if (!ready || clients.size >= limits.maxClients) {
      socket.destroy();
      return;
    }
    trackClient(socket, clients, limits);
  });
  await new Promise<void>((accept, reject) => {
    server.once('error', reject);
    server.listen(options.socketPath, () => {
      server.removeListener('error', reject);
      accept();
    });
  });
  try {
    await chmod(options.socketPath, 0o600);
    if (!server.listening || closing) throw new Error('Egress listener closed during startup');
  } catch (error) {
    await close();
    throw error;
  }
  ready = true;
  return { close };
}
