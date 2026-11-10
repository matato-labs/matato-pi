import type { FastifyInstance } from 'fastify';

import type { SnapshotEvent } from '../../shared/apiTypes.ts';

import type { Sessions } from '../../domain/sessions/index.ts';

import type { ApiServices } from './index.ts';
import { ApiError } from './errors.ts';
import { object, text } from './schema.ts';
import { historyOptions, sessionHistory, type HistoryQuery } from './sessionHistory.ts';

/** Read full views only for initial subscription and recovery. */
export function createSnapshots(sessions: Sessions) {
  return {
    get(id: string, query: HistoryQuery = {}) {
      const metadata = sessions.get(id);

      if (!metadata) throw new ApiError(404, 'Session not found');

      const snapshot = sessions.snapshot(id);
      const { view, history } = sessionHistory(snapshot.view, query);

      return {
        ...(history ? { history } : {}),
        sequence: snapshot.sequence,
        view: sessions.displayView(id, view),
        metadata,
      };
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
  payload: SnapshotEvent & { session_id: string },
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

function subscribe(
  socket: LiveSocket,
  id: string,
  {
    services,
    snapshots,
    query,
  }: { services: ApiServices; snapshots: Snapshots; query: HistoryQuery },
) {
  const initial = snapshots.get(id, query);
  let sequence = initial.sequence;
  const initialized = sendSnapshot(socket, { ...initial, type: 'snapshot', session_id: id });

  const unsubscribe = services.sessions.subscribe(id, async (notification) => {
    try {
      await initialized;

      if (socket.readyState !== 1) return;

      if (notification.sequence <= sequence) return;

      if (
        notification.update.type === 'resync' ||
        notification.update.type === 'snapshot' ||
        notification.sequence !== sequence + 1 ||
        !notification.change
      ) {
        const snapshot = snapshots.get(id, query);

        // Recovery reads are current state, never state at the delayed notification's sequence.
        sequence = snapshot.sequence;
        await sendSnapshot(socket, { ...snapshot, type: 'snapshot', session_id: id });

        return;
      }

      sequence = notification.sequence;
      await sendSnapshot(socket, {
        type: 'change',
        session_id: id,
        sequence,
        change: notification.change,
        metadata: notification.metadata,
      });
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
  app.get<{ Querystring: { session_id: string; history_limit?: string } }>(
    '/api/ui/events',
    {
      websocket: true,
      schema: {
        querystring: object({ session_id: { ...text, minLength: 1 }, history_limit: text }, [
          'session_id',
        ]),
      },
      preValidation: async (request) => {
        historyOptions(request.query);

        if (typeof request.query.session_id !== 'string' || !request.query.session_id)
          throw new ApiError(422, 'Invalid session_id');

        if (!services.sessions.get(request.query.session_id))
          throw new ApiError(404, 'Session not found');
      },
    },
    (socket, request) => {
      const unsubscribe = subscribe(socket, request.query.session_id, {
        services,
        snapshots,
        query: { history_limit: request.query.history_limit },
      });

      socket.on('close', unsubscribe);
      socket.on('error', unsubscribe);

      // This socket is outbound-only; commands retain HTTP schema validation.
      socket.on('message', () => socket.close(1008, 'Use HTTP commands'));
    },
  );
}
