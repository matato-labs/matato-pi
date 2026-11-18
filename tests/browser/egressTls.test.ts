import { X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:https';
import { connect, isIP, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect as connectTls, type TLSSocket } from 'node:tls';

import { afterEach, beforeEach, expect, test } from 'vitest';

import type { EgressGateway } from '../../src/browser/egress.ts';
import type { EgressAddress, EgressNetwork } from '../../src/browser/egressNetwork.ts';
import { startGateway } from '../../src/browser/egressServer.ts';

// Disposable fixture CA/key, generated locally. Never used outside this owned test server.
const key = `-----BEGIN PRIVATE KEY-----
MIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQCYlX2UR+L05rxM
VJUNOeWP+WC7cX6ZzGWreaG1Y21ZOmMUcq1ZGhTXCEcHHML/iJswl7ptnWTHeLYV
KATFp4PWva9dgz6ys84bgRetVo11yLsivjw6lv2j5Upu6Je396ejSiUkBeKHicmi
j0Bq/ZZdcbbo91xx9vySdF4uhxcHCH1RlF3rWYQK2ZVj0m248sJ3GYyXO3dJrqLk
kfnDS3qPVoEWmbgSjQCZ2MComnqy7lH/2EfbXmoG6vuCd5LEG2g5WUJKQYH8XmEn
lwbKB+4vDmG7eZE4V+QxopMO4D8TeSdm+7zPh57KBHPf0mnDKjAXEfcR4J1VnmaG
QdO0JpERAgMBAAECggEAAedvJ80aGJ3ivIXbbozh98kID0y+NIF9xQ0VctHS3u+8
5efcsImEGC8X8k92QjmwXJPPIXAq7leL96F+RkBl83V+YUmKjDC01ihnLQxBA4bR
yYAj2KQS1hNN2YqU3piEPrQVmLCLXC9ArTLyDge8My4wpvFzxY8MRbBWrshUJev8
8b20cnzhYz1QwoRrJOrQvtldLIlS/niJ1D47/cYPGChH88ckv++tVXD64IJkvNhJ
x2A2Rh/NN73rG3eS2zpNXwPxyxESFV6sjCRXDFYU2DGeUP0WSAhanMa3y8u1287C
QSZmt0ze2sjT7jgxqRft6YiJye8Y913cIWg2ZaZQ4QKBgQDSGH4gBnkFP8fPyYZh
l0P5OZYGquURuWaN/lFwJ9R0ssz+M+Ps2AYWmxvL/LQPIAsU/3aK3ZFRez+3/5uq
0Z2eN0RFrF+HG66L+w//k7j50cjV630EnaL2XsrcY5sWd5cM0kUQGdfzE2R8JF7y
HNZ+aZVAmYZVs9XyjBsKULRuoQKBgQC57CHw6BSsYT2irIivgaihjSVLONq4gKO0
of3d8mSxeKQprE+KrifnMw2KJZCIkmPz6pID8arKUESeEkmepJhTmlS/koTxhmUV
YhdBiX6nlfYXjALNt12HUvvYjN11S7DwSqwc2TAkBmP0gkO1iipLRRFmKsG6d3EA
SaHPZhQ8cQKBgGKHaAb+4hyrF7sD6Mi11wP3lLtVxA324/itj2XI2CNOg0Kn9Tlq
6hgJ8BRPU+ZQAcJ8OAzR8kfDRFO3RTrsCT5c7uC6ASbsvYQaXxteHP7T+psQUFYs
03M1a2/GKsJznVw+9HKjnBn8O0DZEcn76j/opj1ggpaIu0p/mGLTDHthAoGAJdMR
cKZ2lj9OP8skH7icKwnBHZWagdDB/Vy7fizzKVvm4geJQyh9O78aMRHFXtORfC0r
uZuv6Gr+Gr6Tta+8wb1zImpXm5+A7yG+o3mqh8OthkrYwytb3s0WKY82+scEX06B
x3i0H5AhQ7xAtC1Av4F0sblfImVsWuegAMa+tTECgYAlq76BKl8+VbZGslV3Osn5
/NM8heA3GH/V+jf2C4mQ7wYaC2qvfFGqvZHmro4hz4F4dl2uf/lKlxPpOEXipv4k
MgZZxdcSlYiYV6PSg65JQqbCSbpRawQnT3L+A3B1sy6h+r1nfJaZMrLqDKcxlp2L
nUlB/uFz2P7SpiSsvRsujQ==
-----END PRIVATE KEY-----
`;
const cert = `-----BEGIN CERTIFICATE-----
MIIDSDCCAjCgAwIBAgIUTxK7LbrNMLEVn+LFIxnKrC0kJhswDQYJKoZIhvcNAQEL
BQAwITEfMB0GA1UEAwwWcHVibGljLmZpeHR1cmUuaW52YWxpZDAgFw0yNjExMTgw
OTIxMDRaGA8yMTI2MTAyNTA5MjEwNFowITEfMB0GA1UEAwwWcHVibGljLmZpeHR1
cmUuaW52YWxpZDCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBAJiVfZRH
4vTmvExUlQ055Y/5YLtxfpnMZat5obVjbVk6YxRyrVkaFNcIRwccwv+ImzCXum2d
ZMd4thUoBMWng9a9r12DPrKzzhuBF61WjXXIuyK+PDqW/aPlSm7ol7f3p6NKJSQF
4oeJyaKPQGr9ll1xtuj3XHH2/JJ0Xi6HFwcIfVGUXetZhArZlWPSbbjywncZjJc7
d0muouSR+cNLeo9WgRaZuBKNAJnYwKiaerLuUf/YR9teagbq+4J3ksQbaDlZQkpB
gfxeYSeXBsoH7i8OYbt5kThX5DGikw7gPxN5J2b7vM+HnsoEc9/SacMqMBcR9xHg
nVWeZoZB07QmkRECAwEAAaN2MHQwHQYDVR0OBBYEFL531LRaCtD3smh2i1xvHJ6d
J87yMB8GA1UdIwQYMBaAFL531LRaCtD3smh2i1xvHJ6dJ87yMA8GA1UdEwEB/wQF
MAMBAf8wIQYDVR0RBBowGIIWcHVibGljLmZpeHR1cmUuaW52YWxpZDANBgkqhkiG
9w0BAQsFAAOCAQEAJFp3ji0qxGHRMlNFBHYa9u6+4WyE120DM62td040HxqqztZS
XKQxYrGtawF9YFKdWmhtN/1gowrKfjPOHWIJQuU/a/fJQGfNo+mCBeHSUlkayeav
nBrNYN+3IRAKPZ5Rp34kmjU/3xLqk6FuQQ/1GTkemEaCt8y4yY+FORjKSS9Tw52G
s56R+Bqcgd/hY8xDWjvFK+kwEk+JmFrJ5zZjaLcBvQ8a+bsyi+vckX2pzXh0kAGJ
Q4tCjw8YRZSv9BAMthRD603eS2XKXNYeVZ9DMcCE5fr1OsX4iOPmg132DUuqzAd6
q2YVhn5VBW42rhiN39cZUw73wiUxM66wOd155g==
-----END CERTIFICATE-----
`;

let directory: string;
let socketPath: string;
let gateway: EgressGateway;
let origin = createServer();
let originHits: number;
let answer: EgressAddress;
let ingress: EgressAddress;
let lookups: Array<string>;
let dials: Array<{ address: string; family: number; port: number }>;
const sockets = new Set<Socket>();

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'egress-tls-'));
  socketPath = join(directory, 'gateway.sock');
  originHits = 0;
  lookups = [];
  dials = [];
  answer = { address: '93.184.216.34', family: 4 };
  ingress = { address: '93.184.216.35', family: 4 };
  origin = createServer({ key, cert }, (_request, response) => {
    originHits++;
    response.end('OWNED_END_TO_END_TLS');
  });
  origin.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  origin.on('upgrade', (_request, socket) => {
    originHits++;
    socket.end(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n\x81\x10OWNED_WS_FIXTURE',
    );
  });
  origin.listen(0, '127.0.0.1');
  await once(origin, 'listening');
  const bound = origin.address();
  if (!bound || typeof bound === 'string') throw new Error('Missing owned TLS listener');
  const port = bound.port;
  const network: EgressNetwork = {
    async resolve(hostname, signal) {
      signal.throwIfAborted();
      lookups.push(hostname);
      if (hostname === 'app.fixture.invalid') return [ingress];
      return isIP(hostname)
        ? [{ address: hostname, family: isIP(hostname) === 6 ? 6 : 4 }]
        : [answer];
    },
    connect(address, destinationPort) {
      dials.push({ ...address, port: destinationPort });
      return connect({ host: '127.0.0.1', port });
    },
    interfaceAddresses: () => ['127.0.0.1', '::1'],
  };
  gateway = await startGateway({ socketPath, deniedHosts: ['app.fixture.invalid'] }, network);
});

afterEach(async () => {
  await gateway?.close();
  for (const socket of sockets) socket.destroy();
  origin.closeAllConnections();
  await new Promise<void>((done) => origin.close(() => done()));
  await rm(directory, { recursive: true, force: true });
});

function tunnel(
  authority = 'public.fixture.invalid:443',
): Promise<{ status: number; socket: Socket }> {
  return new Promise((accept, reject) => {
    const outgoing = request({
      socketPath,
      method: 'CONNECT',
      path: authority,
      headers: { host: authority },
      agent: false,
    });
    outgoing.on('error', reject);
    outgoing.on('connect', (response, socket, head) => {
      expect(head.length).toBe(0);
      accept({ status: response.statusCode ?? 0, socket });
    });
    outgoing.end();
  });
}

async function secureTunnel(authority?: string): Promise<TLSSocket> {
  const admission = await tunnel(authority);
  expect(admission.status).toBe(200);
  const socket = connectTls({
    socket: admission.socket,
    servername: 'public.fixture.invalid',
    ca: cert,
  });
  await once(socket, 'secureConnect');
  expect(socket.authorized).toBe(true);
  expect(socket.getPeerCertificate().fingerprint256).toBe(new X509Certificate(cert).fingerprint256);
  return socket;
}

async function exchange(socket: TLSSocket, payload: string): Promise<string> {
  let reply = '';
  socket.on('data', (chunk: Buffer) => {
    reply += chunk.toString();
  });
  const ended = once(socket, 'end');
  socket.write(payload);
  await ended;
  socket.destroy();
  return reply;
}

test('CONNECT preserves verified end-to-end TLS and encrypted WebSocket upgrade, then denies rebinding', async () => {
  const socket = await secureTunnel();
  expect(
    await exchange(
      socket,
      'GET / HTTP/1.1\r\nHost: public.fixture.invalid\r\nConnection: close\r\n\r\n',
    ),
  ).toContain('OWNED_END_TO_END_TLS');
  const websocket = await secureTunnel();
  const reply = await exchange(
    websocket,
    'GET /websocket HTTP/1.1\r\nHost: public.fixture.invalid\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: Zml4dHVyZS1rZXktMTIzNA==\r\n\r\n',
  );
  expect(reply).toContain('101 Switching Protocols');
  expect(reply).toContain('OWNED_WS_FIXTURE');
  answer = { address: '127.0.0.1', family: 4 };

  const rejected = await tunnel();
  expect(rejected.status).toBe(403);
  rejected.socket.destroy();

  expect(lookups.filter((host) => host === 'public.fixture.invalid')).toHaveLength(3);
  expect(dials).toEqual([
    { address: '93.184.216.34', family: 4, port: 443 },
    { address: '93.184.216.34', family: 4, port: 443 },
  ]);
  expect(originHits).toBe(2);
});

test('numeric public IPv6 CONNECT is pinned and rechecks ingress addresses before another tunnel', async () => {
  const socket = await secureTunnel('[2606:4700:4700::1111]:443');
  expect(
    await exchange(
      socket,
      'GET / HTTP/1.1\r\nHost: public.fixture.invalid\r\nConnection: close\r\n\r\n',
    ),
  ).toContain('OWNED_END_TO_END_TLS');
  ingress = { address: '2606:4700:4700:0:0:0:0:1111', family: 6 };

  const rejected = await tunnel('[2606:4700:4700::1111]:443');
  expect(rejected.status).toBe(403);
  rejected.socket.destroy();

  expect(dials).toEqual([{ address: '2606:4700:4700::1111', family: 6, port: 443 }]);
  expect(originHits).toBe(1);
});

test('untrusted TLS certificates remain rejected by the client through CONNECT', async () => {
  const admission = await tunnel();
  const socket = connectTls({ socket: admission.socket, servername: 'public.fixture.invalid' });

  const [error] = (await once(socket, 'error')) as [NodeJS.ErrnoException];

  expect(error.code).toBe('DEPTH_ZERO_SELF_SIGNED_CERT');
  socket.destroy();
  expect(originHits).toBe(0);
});
