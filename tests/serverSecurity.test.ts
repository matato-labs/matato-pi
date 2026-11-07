import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import WebSocket from 'ws';

import { get, type IncomingMessage } from 'node:http';

import { afterEach, describe, expect, it } from 'vitest';

import { createApplication } from '../src/server/bootstrap.ts';
import {
  createBridge,
  protectLocalServer,
  validateExternalOrigin,
} from '../src/server/security.ts';

const servers: Array<ReturnType<typeof Fastify>> = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

async function serve(externalOrigin?: string) {
  const app = Fastify();

  servers.push(app);
  protectLocalServer(app, externalOrigin);
  await app.register(websocket);
  app.get('/api/test', () => ({ ok: true }));
  app.get('/events', { websocket: true }, (socket) => socket.send('ready'));

  const origin = await app.listen({ host: '127.0.0.1', port: 0 });

  return { app, origin };
}

function request(origin: string, headers: Record<string, string | undefined>) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    get(`${origin}/api/test`, { headers }, (response) => {
      response.resume();
      resolve(response);
    }).on('error', reject);
  });
}

function upgrade(origin: string, headers: Record<string, string>) {
  return new Promise<number>((resolve, reject) => {
    const socket = new WebSocket(`${origin.replace('http:', 'ws:')}/events`, {
      headers,
      handshakeTimeout: 2_000,
    });
    socket.on('open', () => {
      socket.terminate();
      socket.once('close', () => resolve(101));
    });
    socket.on('unexpected-response', (_request, response) => {
      response.destroy();
      socket.terminate();
      resolve(response.statusCode ?? 0);
    });
    socket.on('error', reject);
  });
}

const externalOrigin = 'https://pi.example:8443';
const externalHost = 'pi.example:8443';

describe('external origin configuration', () => {
  it.each([
    '',
    'not a URL',
    'http://pi.example',
    'wss://pi.example',
    'https://user:password@pi.example',
    'https://@pi.example',
    'https://pi.example\\\\path',
    'https://pi.example/path',
    'https://pi.example/path/..',
    'https://pi.example?query=1',
    'https://pi.example?',
    'https://pi.example#fragment',
    'https://pi.example#',
    ' https://pi.example',
  ])('rejects invalid external origin configuration: %s', (value) => {
    expect(() => validateExternalOrigin(value)).toThrow();
  });

  it('accepts only a root HTTPS URL and allows an optional root slash', () => {
    expect(validateExternalOrigin(undefined)).toBeUndefined();
    expect(validateExternalOrigin(externalOrigin)?.origin).toBe(externalOrigin);
    expect(validateExternalOrigin(`${externalOrigin}/`)?.origin).toBe(externalOrigin);
    expect(validateExternalOrigin('https://pi.example:443/')?.origin).toBe('https://pi.example');
  });

  it('rejects invalid application configuration before starting resource acquisition', () => {
    expect(() => createApplication({ externalOrigin: 'http://pi.example' })).toThrow();
  });
});

describe('configured external ingress', () => {
  it('allows preserved and rewritten proxy Hosts while keeping local ingress', async () => {
    const { origin } = await serve(`${externalOrigin}/`);
    const localHost = new URL(origin).host;

    for (const headers of [
      { Host: externalHost },
      { Host: externalHost, Origin: externalOrigin },
      { Host: localHost, Origin: externalOrigin },
      { Host: localHost, Origin: origin },
      { Host: localHost },
    ]) {
      const response = await request(origin, headers);
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-security-policy']).toContain("connect-src 'self' ws: wss:");
    }
  });

  it.each([
    { Host: 'pi.example' },
    { Host: 'pi.example:8444' },
    { Host: 'pi.example.attacker:8443' },
    { Host: 'attacker.example', 'X-Forwarded-Host': externalHost },
    { Host: externalHost, Origin: 'http://pi.example:8443' },
    { Host: externalHost, Origin: 'https://pi.example' },
    { Host: externalHost, Origin: 'https://pi.example:8444' },
    { Host: externalHost, Origin: 'https://pi.example.attacker:8443' },
    { Host: externalHost, Origin: `${externalOrigin}/` },
    { Host: externalHost, Origin: 'null' },
    { Host: externalHost, Origin: externalOrigin, 'Sec-Fetch-Site': 'cross-site' },
  ])('rejects external Host or Origin spoofing: %j', async (headers) => {
    const { origin } = await serve(externalOrigin);
    expect((await request(origin, headers)).statusCode).toBe(403);
  });

  it('does not extend local Host ports, local Origins, or trust forwarded headers', async () => {
    const { origin } = await serve(externalOrigin);
    const localHost = new URL(origin).host;
    for (const headers of [
      { Host: '127.0.0.1:1', Origin: externalOrigin },
      { Host: localHost, Origin: 'http://localhost:1' },
      { Host: localHost, Origin: 'https://pi.example:8444' },
      { Host: externalHost, Origin: origin },
      {
        Host: localHost,
        Origin: 'https://attacker.example',
        'X-Forwarded-Host': externalHost,
        'X-Forwarded-Proto': 'https',
      },
    ]) {
      expect((await request(origin, headers)).statusCode).toBe(403);
    }
  });
});

describe('loopback and WebSocket protection', () => {
  it('keeps external ingress disabled by default', async () => {
    const { origin } = await serve();
    for (const headers of [
      { Host: externalHost },
      { Origin: externalOrigin },
      { Host: '127.0.0.1:1' },
    ]) {
      expect((await request(origin, headers)).statusCode).toBe(403);
    }
  });

  it('applies ingress protection before real WebSocket upgrades', async () => {
    const { origin } = await serve(externalOrigin);
    expect(await upgrade(origin, { Host: externalHost, Origin: externalOrigin })).toBe(101);
    expect(await upgrade(origin, { Origin: externalOrigin })).toBe(101);
    expect(await upgrade(origin, { Origin: origin })).toBe(101);
    expect(await upgrade(origin, { Host: 'attacker.example', Origin: externalOrigin })).toBe(403);
    expect(await upgrade(origin, { Host: externalHost, Origin: 'http://pi.example:8443' })).toBe(
      403,
    );
    expect(await upgrade(origin, { Origin: externalOrigin, 'Sec-Fetch-Site': 'cross-site' })).toBe(
      403,
    );

    const local = await serve();
    expect(await upgrade(local.origin, { Origin: externalOrigin })).toBe(403);
  });

  it('accepts same-origin requests but rejects DNS rebinding and cross-site calls', async () => {
    const { origin } = await serve();

    expect((await fetch(`${origin}/api/test`, { headers: { Origin: origin } })).status).toBe(200);
    expect(
      (await fetch(`${origin}/api/test`, { headers: { Origin: 'https://attacker.example' } }))
        .status,
    ).toBe(403);

    const rebound = await new Promise<number | undefined>((resolve, reject) => {
      get(`${origin}/api/test`, { headers: { Host: 'attacker.example' } }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).on('error', reject);
    });

    expect(rebound).toBe(403);
    expect(
      (await fetch(`${origin}/api/test`, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status,
    ).toBe(403);
  });
});

describe('internal bridge generations', () => {
  it('fences revoked process generations without revoking a replacement', () => {
    const bridge = createBridge();
    const oldToken = bridge.issue('session', 42, 'old');
    const token = bridge.issue('session', 42, 'new');

    expect(bridge.scope(`Bearer ${token}`)).toMatchObject({
      sessionId: 'session',
      agentId: 42,
      generation: 'new',
    });

    bridge.revoke('session', 'old');

    expect(bridge.scope(`Bearer ${oldToken}`)).toBeUndefined();
    expect(bridge.scope(`Bearer ${token}`)).toBeDefined();

    bridge.revoke('session');

    expect(bridge.scope(`Bearer ${token}`)).toBeUndefined();
    expect(bridge.scope('Bearer forged')).toBeUndefined();
  });
});
