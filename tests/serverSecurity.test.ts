import Fastify from 'fastify';

import { get } from 'node:http';

import { afterEach, describe, expect, it } from 'vitest';

import { createBridge, protectLocalServer } from '../src/server/security.js';

const servers: Array<ReturnType<typeof Fastify>> = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

async function serve() {
  const app = Fastify();

  servers.push(app);
  protectLocalServer(app);
  app.get('/api/test', () => ({ ok: true }));

  const origin = await app.listen({ host: '127.0.0.1', port: 0 });

  return { app, origin };
}

describe('private local API', () => {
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
