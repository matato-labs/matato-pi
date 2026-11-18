import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect, isIP, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach } from 'vitest';

import type { EgressGateway, EgressLimits } from '../../src/browser/egress.ts';
import type { EgressAddress, EgressNetwork } from '../../src/browser/egressNetwork.ts';
import { startGateway } from '../../src/browser/egressServer.ts';

export const fixture: {
  gateway?: EgressGateway;
  handler: (request: IncomingMessage, response: ServerResponse) => void;
  interfaces: Array<string>;
} = { handler: () => {}, interfaces: [] };

export const publicIp = '93.184.216.34';
export const ingressIp = '93.184.216.35';
export const publicV6 = '2606:4700:4700::1111';
export const deniedHosts = ['app.fixture.invalid'];
export const address = (ip: string): EgressAddress => ({
  address: ip,
  family: isIP(ip) === 6 ? 6 : 4,
});

export let directory: string;
export let socketPath: string;

let origin = createServer();
export let originPort: number;
export let requests: Array<{ path: string; headers: IncomingMessage['headers']; body: string }>;
export let answers: Map<string, Array<EgressAddress>>;
export let lookups: Array<string>;
export let dials: Array<{ address: string; family: number; port: number }>;

export let network: EgressNetwork;

export const sockets = new Set<Socket>();

async function setUp(): Promise<void> {
  directory = await mkdtemp(join(tmpdir(), 'egress-'));
  socketPath = join(directory, 'gateway.sock');
  requests = [];
  answers = new Map([
    ['public.fixture.invalid', [address(publicIp)]],
    ['app.fixture.invalid', [address(ingressIp)]],
  ]);
  lookups = [];
  dials = [];
  fixture.interfaces = ['127.0.0.1', '::1'];
  fixture.handler = (_request, response) => response.end('OWNED_PUBLIC_FIXTURE');
  origin = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => {
      body += chunk;
    });
    request.on('end', () => {
      requests.push({ path: request.url ?? '', headers: request.headers, body });
      fixture.handler(request, response);
    });
  });
  origin.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  origin.listen(0, '127.0.0.1');
  await once(origin, 'listening');
  const bound = origin.address();
  if (!bound || typeof bound === 'string') throw new Error('Missing owned listener');
  originPort = bound.port;
  network = {
    async resolve(hostname, signal) {
      signal.throwIfAborted();
      lookups.push(hostname);
      return isIP(hostname) ? [address(hostname)] : (answers.get(hostname) ?? []);
    },
    connect(destination, port) {
      dials.push({ ...destination, port });
      // Only the transport is replaced: the real policy must approve a numeric public address first.
      return connect({ host: '127.0.0.1', port: originPort });
    },
    interfaceAddresses: () => fixture.interfaces,
  };
}

async function tearDown(): Promise<void> {
  await fixture.gateway?.close();
  fixture.gateway = undefined;
  for (const socket of sockets) socket.destroy();
  origin.closeAllConnections();
  await new Promise<void>((done) => origin.close(() => done()));
  await rm(directory, { recursive: true, force: true });
}

export async function start(limits?: Partial<EgressLimits>): Promise<void> {
  fixture.gateway = await startGateway({ socketPath, deniedHosts, limits }, network);
}

export function rawRequest(value: string): Promise<string> {
  return new Promise((accept, reject) => {
    const socket = connect(socketPath);
    let response = '';
    socket.setTimeout(2000, () => socket.destroy(new Error('Fixture deadline')));
    socket.on('connect', () => socket.write(value));
    socket.on('data', (chunk: Buffer) => {
      response += chunk.toString();
    });
    socket.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ECONNRESET' && error.code !== 'EPIPE') reject(error);
    });
    socket.on('close', () => accept(response));
  });
}

export function get(
  target = 'http://public.fixture.invalid/',
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string; headers: IncomingMessage['headers'] }> {
  return new Promise((accept, reject) => {
    const outgoing = request(
      {
        socketPath,
        path: target,
        headers: { host: new URL(target).host, ...headers },
        agent: false,
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          body += chunk;
        });
        response.on('end', () =>
          accept({ status: response.statusCode ?? 0, body, headers: response.headers }),
        );
        response.on('error', reject);
      },
    );
    outgoing.on('error', reject);
    outgoing.end();
  });
}

export function httpLine(target: string, host = 'public.fixture.invalid'): string {
  return `GET ${target} HTTP/1.1\r\nHost: ${host}\r\n\r\n`;
}

export function useEgressFixture(): void {
  beforeEach(setUp);
  afterEach(tearDown);
}
