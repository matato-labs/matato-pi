import type { FastifyInstance } from 'fastify';

import type { SessionNotification, Sessions } from '../../domain/sessions/index.ts';

import type { ApiServices } from './index.ts';
import { ApiError } from './errors.ts';
import { object, text } from './schema.ts';
import { updateHint, viewSnapshot, type Hints } from './view.ts';

/**
 * Create snapshot access with a bounded cache of session display hints.
 * @param sessions - Session service that supplies metadata and semantic views.
 * @returns Snapshot lookup and hint update methods sharing the cache.
 */
export function createSnapshots(sessions: Sessions) {
  const hints = new Map<string, Hints>();

  return {
    /**
     * Read a session snapshot and merge its cached display hints.
     * @param id - Session identifier.
     * @returns Current sequence, public view, and session metadata.
     * @throws {ApiError} With status 404 if the session does not exist.
     */
    get(id: string) {
      // Capture answer IDs before the view; never await and include answers completed later.
      const metadata = sessions.get(id);

      if (!metadata) throw new ApiError(404, 'Session not found');

      const snapshot = sessions.snapshot(id);

      return {
        sequence: snapshot.sequence,
        view: viewSnapshot(snapshot.view, hints.get(id) ?? { notices: [] }),
        metadata,
      };
    },

    /**
     * Cache hint notifications, retaining at most 128 sessions.
     * @param notification - Session update; non-hint updates are ignored.
     * @returns Nothing; updates the shared hint cache.
     */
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
  /**
   * Queue a serialized message for transmission.
   * @param data - Serialized WebSocket message.
   * @param callback - Completion callback; receives an error if transmission fails.
   * @returns Nothing; completion is reported through the callback.
   */
  send(data: string, callback: (error?: Error) => void): void;

  /**
   * Start a WebSocket closing handshake.
   * @param code - WebSocket close status code.
   * @param reason - Public reason for closing the connection.
   * @returns Nothing; starts connection shutdown.
   */
  close(code: number, reason: string): void;

  /**
   * Destroy the socket without waiting for a closing handshake.
   * @returns Nothing; terminates the connection.
   */
  terminate(): void;
}

/**
 * Send a snapshot, replacing oversized views with resync notices and limiting queued bytes.
 * @param socket - Outbound socket; slow or failed connections are terminated.
 * @param payload - Complete snapshot or change with its session identifier.
 * @returns A promise settled after sending, timeout, or an early connection check.
 * @throws {Error} If serialization or a synchronous socket operation fails.
 */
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

/**
 * Register outbound-only WebSocket session events with session validation.
 * @param app - Fastify scope with the WebSocket plugin installed.
 * @param services - Session services used to validate and subscribe to sessions.
 * @param snapshots - Shared snapshot lookup and display hint cache.
 * @returns Nothing; registers the event route.
 */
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
