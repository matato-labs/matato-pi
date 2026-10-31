import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';

export interface BridgeScope {
  sessionId: string;
  agentId: number | null;
  generation: string;
  caller: string;
}

export function createBridge() {
  const credentials = new Map<string, BridgeScope>();
  const digest = (value: string) => createHash('sha256').update(value).digest('hex');
  return {
    issue(sessionId: string, agentId: number | null, generation: string) {
      for (const [key, scope] of credentials)
        if (scope.sessionId === sessionId) credentials.delete(key);
      const token = randomBytes(32).toString('base64url');
      const caller = digest(token);
      credentials.set(caller, { sessionId, agentId, generation, caller });
      return token;
    },
    scope(authorization: string | undefined) {
      if (!authorization?.startsWith('Bearer ')) return undefined;
      return credentials.get(digest(authorization.slice(7)));
    },
    updateGeneration(sessionId: string, generation: string) {
      for (const scope of credentials.values())
        if (scope.sessionId === sessionId) scope.generation = generation;
    },
    revoke(sessionId: string, generation?: string) {
      for (const [key, scope] of credentials) {
        if (scope.sessionId === sessionId && (!generation || scope.generation === generation))
          credentials.delete(key);
      }
    },
    clear() {
      credentials.clear();
    },
  };
}

export type Bridge = ReturnType<typeof createBridge>;

export function protectLocalServer(app: FastifyInstance) {
  app.addHook('onRequest', async (request, reply) => {
    const host = request.headers.host;
    const match = host?.match(/^(127\.0\.0\.1|localhost|\[::1\])(?::(\d+))?$/);
    if (!match || (match[2] ? Number(match[2]) : 80) !== request.raw.socket.localPort) {
      return reply.code(403).send({ error: 'Invalid Host' });
    }
    const origin = request.headers.origin;
    if (origin && origin !== `http://${host}`)
      return reply.code(403).send({ error: 'Invalid Origin' });
    if (request.headers['sec-fetch-site'] === 'cross-site')
      return reply.code(403).send({ error: 'Cross-site request blocked' });
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Cross-Origin-Resource-Policy', 'same-origin');
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' ws:; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    );
  });
}
