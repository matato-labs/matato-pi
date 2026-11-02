import { createHash, randomBytes } from 'node:crypto';

import type { FastifyInstance } from 'fastify';

export interface BridgeScope {
  sessionId: string;
  agentId: number | null;
  generation: string;
  caller: string;
}

/**
 * Create an in-memory bridge credential registry that stores only token digests.
 * @returns Credential issuance, lookup, generation update, and revocation operations.
 */
export function createBridge() {
  const credentials = new Map<string, BridgeScope>();
  const digest = (value: string) => createHash('sha256').update(value).digest('hex');

  return {
    /**
     * Replace all existing credentials for a session with one random token.
     * @param sessionId - Session receiving access.
     * @param agentId - Owning agent, or null when unassigned.
     * @param generation - Runtime generation authorized by the token.
     * @returns The bearer token; only its digest is retained.
     * @throws If secure random token generation fails.
     */
    issue(sessionId: string, agentId: number | null, generation: string) {
      for (const [key, scope] of credentials)
        if (scope.sessionId === sessionId) credentials.delete(key);

      const token = randomBytes(32).toString('base64url');
      const caller = digest(token);
      credentials.set(caller, { sessionId, agentId, generation, caller });
      return token;
    },

    /**
     * Resolve a bearer credential to its current session scope.
     * @param authorization - Authorization header to authenticate.
     * @returns The stored scope, or undefined for missing or invalid credentials.
     */
    scope(authorization: string | undefined) {
      if (!authorization?.startsWith('Bearer ')) return undefined;
      return credentials.get(digest(authorization.slice(7)));
    },

    /**
     * Authorize an existing session credential for a new generation.
     * @param sessionId - Session whose scope changes.
     * @param generation - Current runtime generation.
     * @returns Nothing.
     */
    updateGeneration(sessionId: string, generation: string) {
      for (const scope of credentials.values())
        if (scope.sessionId === sessionId) scope.generation = generation;
    },

    /**
     * Delete credentials for a session, optionally limited to one generation.
     * @param sessionId - Session whose access must end.
     * @param generation - Generation to revoke, or omit to revoke all.
     * @returns Nothing.
     */
    revoke(sessionId: string, generation?: string) {
      for (const [key, scope] of credentials) {
        if (scope.sessionId === sessionId && (!generation || scope.generation === generation))
          credentials.delete(key);
      }
    },

    /**
     * Revoke every bridge credential during shutdown.
     * @returns Nothing.
     */
    clear() {
      credentials.clear();
    },
  };
}

export type Bridge = ReturnType<typeof createBridge>;

/**
 * Validate an optional external HTTPS origin before acquiring application resources.
 * @param value - Exact HTTPS origin, optionally ending with a root slash.
 * @returns The parsed origin, or undefined when not configured.
 * @throws If the value is not a root HTTPS URL without credentials, query, or fragment.
 */
export function validateExternalOrigin(value: string | undefined) {
  if (value === undefined) return undefined;

  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    !/^https:\/\/[^/?#@\\\s]+\/?$/i.test(value)
  ) {
    throw new Error(
      'External origin must be an exact root HTTPS URL without credentials, query, or fragment',
    );
  }

  return url;
}

function allowedOrigin(
  origin: string | undefined,
  host: string | undefined,
  localHost: boolean,
  external: URL | undefined,
) {
  return !origin || origin === external?.origin || (localHost && origin === `http://${host}`);
}

/**
 * Install loopback and configured external origin ingress protection.
 * @param app - Server to protect before registering application routes.
 * @param externalOrigin - Optional exact external HTTPS origin served by a local proxy.
 * @returns Nothing; rejected requests receive HTTP 403.
 */
export function protectLocalServer(app: FastifyInstance, externalOrigin?: string) {
  const external = validateExternalOrigin(externalOrigin);

  app.addHook('onResponse', async (request, reply) => {
    // Rejected upgrades never reach the WebSocket plugin's request marker and cleanup.
    if (request.headers.upgrade && reply.statusCode === 403) request.raw.socket.destroy();
  });

  app.addHook('onRequest', async (request, reply) => {
    const host = request.headers.host;
    const match = host?.match(/^(127\.0\.0\.1|localhost|\[::1\])(?::(\d+))?$/);
    const localHost = Boolean(
      match && (match[2] ? Number(match[2]) : 80) === request.raw.socket.localPort,
    );
    const externalHost = external !== undefined && host === external.host;
    if (!localHost && !externalHost) {
      return reply.code(403).send({ error: 'Invalid Host' });
    }

    const origin = request.headers.origin;
    if (!allowedOrigin(origin, host, localHost, external))
      return reply.code(403).send({ error: 'Invalid Origin' });
    if (request.headers['sec-fetch-site'] === 'cross-site')
      return reply.code(403).send({ error: 'Cross-site request blocked' });

    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Cross-Origin-Resource-Policy', 'same-origin');
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' ws: wss:; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    );
  });
}
