import type { FastifyInstance } from 'fastify';
import type { SessionNotification, Sessions } from '../../domain/sessions/index.js';
import type { ApiServices } from './index.js';
import { ApiError } from './errors.js';
import { object, text } from './schema.js';
import { updateHint, viewSnapshot, type Hints } from './view.js';

export function createSnapshots(sessions: Sessions) {
  const hints = new Map<string, Hints>();
  return {
    get(id: string) {
      const metadata = sessions.get(id);
      if (!metadata) throw new ApiError(404, 'Session not found');
      const snapshot = sessions.snapshot(id);
      return {
        sequence: snapshot.sequence,
        view: viewSnapshot(snapshot.view, hints.get(id) ?? { notices: [] }),
        metadata,
      };
    },
    update(notification: SessionNotification) {
      if (notification.update.type !== 'hint') return;
      const id = notification.sessionId;
      const next = updateHint(
        hints.get(id) ?? { notices: [] },
        notification.update.event,
        notification.sequence,
      );
      hints.delete(id);
      hints.set(id, next);
      if (hints.size > 128) hints.delete(hints.keys().next().value!);
    },
  };
}
export type Snapshots = ReturnType<typeof createSnapshots>;
export interface LiveSocket {
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string, callback: (error?: Error) => void): void;
  close(code: number, reason: string): void;
  terminate(): void;
}
export async function sendSnapshot(
  socket: LiveSocket,
  payload: ReturnType<Snapshots['get']> & { type: 'snapshot' | 'change'; session_id: string },
): Promise<void> {
  if (socket.readyState !== 1) return;
  const limit = 8 * 1024 * 1024;
  let data = JSON.stringify(payload);
  // Large histories travel over HTTP; only queued wire bytes indicate a slow client.
  if (Buffer.byteLength(data) > limit)
    data = JSON.stringify({
      type: 'resync',
      sequence: payload.sequence,
      session_id: payload.session_id,
    });
  if (socket.bufferedAmount + Buffer.byteLength(data) > limit) {
    socket.close(1013, 'Reconnect to resynchronize');
    socket.terminate();
    return;
  }
  await new Promise<void>((resolve) => {
    const deadline = setTimeout(() => {
      socket.terminate();
      resolve();
    }, 5000);
    deadline.unref();
    socket.send(data, (error) => {
      clearTimeout(deadline);
      if (error) socket.terminate();
      resolve();
    });
  });
}
function subscribe(socket: LiveSocket, id: string, services: ApiServices, snapshots: Snapshots) {
  const initial = snapshots.get(id);
  let sequence = initial.sequence;
  const initialized = sendSnapshot(socket, { ...initial, type: 'snapshot', session_id: id });
  const unsubscribe = services.sessions.subscribe(id, async (notification) => {
    try {
      await initialized;
      if (socket.readyState !== 1) return;
      snapshots.update(notification);
      if (notification.sequence <= sequence) return;
      const snapshot = snapshots.get(id);
      const type =
        notification.update.type === 'resync' || notification.sequence !== sequence + 1
          ? 'snapshot'
          : 'change';
      // The view is semantic and complete; a resync never replays partial deltas.
      sequence = notification.sequence;
      await sendSnapshot(socket, { ...snapshot, sequence, type, session_id: id });
    } catch {
      socket.terminate();
    }
  });
  return unsubscribe;
}
export function registerEvents(
  app: FastifyInstance,
  services: ApiServices,
  snapshots: Snapshots,
): void {
  app.get<{ Querystring: { session_id: string } }>(
    '/api/ui/events',
    {
      websocket: true,
      schema: { querystring: object({ session_id: { ...text, minLength: 1 } }, ['session_id']) },
      preValidation: async (request) => {
        if (!services.sessions.get(request.query.session_id))
          throw new ApiError(404, 'Session not found');
      },
    },
    (socket, request) => {
      const unsubscribe = subscribe(socket, request.query.session_id, services, snapshots);
      socket.on('close', unsubscribe);
      socket.on('error', unsubscribe);
      // This socket is outbound-only; commands retain HTTP schema validation.
      socket.on('message', () => socket.close(1008, 'Use HTTP commands'));
    },
  );
}
