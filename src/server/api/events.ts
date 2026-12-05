import type { HttpApp } from '../httpLifecycle.ts';
import { guard, validate } from './input.ts';
import { openSocket } from './socket.ts';
import type { WebSocket } from 'ws';

import type { SessionReadRequest, SnapshotEvent } from '../../shared/apiTypes.ts';

import type { Sessions } from '../../domain/sessions/index.ts';

import type { ApiServices } from './index.ts';
import { ApiError } from './errors.ts';
import { sessionMetadata } from './sessionMetadata.ts';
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
        metadata: sessionMetadata(metadata),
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

const wireLimit = 8 * 1024 * 1024;

function boundedSnapshot(snapshots: Snapshots, id: string, query: HistoryQuery) {
  let limit = historyOptions(query).limit ?? 50;
  let snapshot = snapshots.get(id, { ...query, history_limit: String(limit) });

  while (Buffer.byteLength(JSON.stringify(snapshot)) > wireLimit - 256 && limit > 1) {
    limit = Math.max(1, Math.floor(limit / 2));
    snapshot = snapshots.get(id, { ...query, history_limit: String(limit) });
  }

  return snapshot;
}

/**
 * Send a bounded frame. An oversized individual value produces a terminal read error.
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

  let data = JSON.stringify(payload);

  if (Buffer.byteLength(data) > wireLimit)
    data = JSON.stringify({
      type: 'error',
      sequence: payload.sequence,
      session_id: payload.session_id,
      ...('request_id' in payload ? { request_id: payload.request_id } : {}),
      error: 'A conversation value exceeds the 8 MiB WebSocket limit.',
    });

  if (socket.bufferedAmount + Buffer.byteLength(data) > wireLimit) {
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
  const initial = boundedSnapshot(snapshots, id, query);
  let sequence = initial.sequence;
  const initialized = sendSnapshot(socket, { ...initial, type: 'snapshot', session_id: id });

  const unsubscribe = services.sessions.subscribe(id, async (notification) => {
    try {
      await initialized;

      if (socket.readyState !== 1) return;

      if (notification.sequence <= sequence) return;

      if (
        ['resync', 'snapshot'].includes(notification.update.type) ||
        notification.sequence !== sequence + 1 ||
        !notification.change
      ) {
        const snapshot = boundedSnapshot(snapshots, id, query);

        // Recovery reads are current state, never state at the delayed notification's sequence.
        sequence = snapshot.sequence;
        await sendSnapshot(socket, { ...snapshot, type: 'snapshot', session_id: id });

        return;
      }

      sequence = notification.sequence;
      const change: SnapshotEvent & { session_id: string } = {
        type: 'change',
        session_id: id,
        sequence,
        change: notification.change,
        metadata: sessionMetadata(notification.metadata),
      };
      const payload =
        Buffer.byteLength(JSON.stringify(change)) > wireLimit
          ? { ...boundedSnapshot(snapshots, id, query), type: 'snapshot' as const, session_id: id }
          : change;

      await sendSnapshot(socket, payload);
    } catch {
      socket.terminate();
    }
  });

  return unsubscribe;
}

function readInteger(value: number, minimum = 0, maximum = Number.MAX_SAFE_INTEGER) {
  return Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function validHistoryRead(value: Extract<SessionReadRequest, { type: 'history' }>) {
  return (
    Object.keys(value).length === 4 &&
    readInteger(value.request_id) &&
    readInteger(value.before) &&
    readInteger(value.limit, 1, 100)
  );
}

function readRequest(data: string): SessionReadRequest {
  const value = JSON.parse(data) as SessionReadRequest;

  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new ApiError(422, 'Invalid read request');
  if (value.type === 'snapshot' && Object.keys(value).length === 1) return value;
  if (value.type !== 'history' || !validHistoryRead(value))
    throw new ApiError(422, 'Invalid read request');

  return value;
}

async function serveRead(
  socket: LiveSocket,
  read: SessionReadRequest,
  { snapshots, id, query }: { snapshots: Snapshots; id: string; query: HistoryQuery },
): Promise<void> {
  try {
    const snapshot = boundedSnapshot(
      snapshots,
      id,
      read.type === 'history'
        ? { before: String(read.before), history_limit: String(read.limit) }
        : query,
    );
    const payload: SnapshotEvent =
      read.type === 'history'
        ? { ...snapshot, type: 'history', request_id: read.request_id }
        : { ...snapshot, type: 'snapshot' };

    await sendSnapshot(socket, { ...payload, session_id: id });
  } catch {
    await sendSnapshot(socket, {
      type: 'error',
      sequence: 0,
      session_id: id,
      ...(read.type === 'history' ? { request_id: read.request_id } : {}),
      error: 'Could not read conversation history.',
    });
  }
}

function registerReads(socket: WebSocket, snapshots: Snapshots, id: string, query: HistoryQuery) {
  let reading = 0;

  socket.on('message', (data, binary) => {
    let read: SessionReadRequest;

    try {
      if (binary) throw new Error('Binary reads are unsupported');
      read = readRequest(data.toString());
    } catch {
      socket.close(1008, 'Invalid read request; use HTTP commands');
      return;
    }

    if (reading >= 4) {
      socket.close(1008, 'Too many pending reads');
      return;
    }

    reading++;
    void serveRead(socket, read, { snapshots, id, query })
      .catch(() => socket.terminate())
      .finally(() => {
        reading--;
      });
  });
}

/**
 * Register WebSocket session reads with session validation. Commands remain HTTP.
 * @param app - Hono application.
 * @param services - Session services used to validate and subscribe to sessions.
 * @param snapshots - Shared snapshot lookup and display hint cache.
 * @returns Nothing; registers the event route.
 */
export function registerEvents(app: HttpApp, services: ApiServices, snapshots: Snapshots): void {
  app.get(
    '/api/ui/events',
    guard((c) => {
      const ids = c.req.queries('session_id');
      const limits = c.req.queries('history_limit');
      if (limits && limits.length !== 1) throw new ApiError(422, 'Invalid history_limit');
      historyOptions(c.req.query());
      if (ids?.length !== 1 || !ids[0]) throw new ApiError(422, 'Invalid session_id');
      if (!services.sessions.get(ids[0])) throw new ApiError(404, 'Session not found');
    }),
    validate<never, { session_id: string; history_limit?: string }>(
      {
        query: object({ session_id: { ...text, minLength: 1 }, history_limit: text }, [
          'session_id',
        ]),
      },
      { websocket: true },
    ),
    (c) =>
      openSocket(c, (socket) => {
        const { session_id: id, history_limit } = c.req.valid('query');
        socket.on('message', (data) => {
          if (!(data instanceof Buffer) || data.length > 1024) socket.close(1009);
        });
        const unsubscribe = subscribe(socket, id, {
          services,
          snapshots,
          query: { history_limit },
        });

        socket.on('close', unsubscribe);
        socket.on('error', unsubscribe);

        registerReads(socket, snapshots, id, { history_limit });
      }),
  );
}
