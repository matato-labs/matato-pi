import type { FastifyRequest } from 'fastify';

import type { SessionContext } from '../../channel/index.js';
import type { BridgeScope } from '../security.js';

import type { ApiServices } from './index.js';
import { ApiError } from './errors.js';

/** Resolve the host-issued bridge credential without accepting caller identity fields. */
export function bridgeScope(request: FastifyRequest, services: ApiServices): BridgeScope {
  const credential = services.bridge.scope(request.headers.authorization);

  if (!credential) throw new ApiError(401, 'unauthorized');

  return credential;
}

function requirePeer(credential: BridgeScope, services: ApiServices, message: string): void {
  try {
    const context = services.sessions.peerContext(credential.sessionId);

    if (context.generation !== credential.generation || context.agent_id !== credential.agentId)
      throw new Error('stale');
  } catch {
    throw new ApiError(403, message);
  }
}

/** Bind a tool request to its exact live bot session and runtime generation. */
export function sessionSource(
  request: FastifyRequest,
  services: ApiServices,
  bot: boolean,
): SessionContext {
  const credential = bridgeScope(request, services);
  const message = bot
    ? 'Source session does not match bridge credential'
    : 'invalid_session_context';

  if (!credential.sessionId || request.headers['x-matato-pi-session'] !== credential.sessionId)
    throw new ApiError(403, message);

  requirePeer(credential, services, message);

  return {
    session_id: credential.sessionId,
    agent_id: credential.agentId,
    generation: credential.generation,
  };
}

/** Read a bridge caller while preserving standalone channel-delivery credentials. */
export function bridgeCaller(request: FastifyRequest, services: ApiServices): string {
  const credential = bridgeScope(request, services);

  if (credential.sessionId) requirePeer(credential, services, 'invalid_session_context');

  return credential.caller;
}
