import type { WebSocket } from 'ws';
import type { HttpContext } from '../httpLifecycle.ts';

export function openSocket(c: HttpContext, connect: (socket: WebSocket) => void) {
  return c.env.acceptSocket?.(connect) ?? c.body(null, 404);
}
