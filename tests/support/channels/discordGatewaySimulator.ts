import { WebSocket, WebSocketServer } from 'ws';

import { discordBotId, discordToken } from './providerTypes.ts';

import type { GatewayConnection, JsonObject } from './providerTypes.ts';

interface GatewayClient {
  socket: WebSocket;
  connection: GatewayConnection;
  sessionId: string;
  dropHeartbeatAcks: boolean;
}

interface GatewayState {
  connections: Array<GatewayConnection>;
  active: Map<WebSocket, GatewayClient>;
  sessions: Set<string>;
  identified(): void;
}

function send(socket: WebSocket, frame: JsonObject): void {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
}

function dispatch({ socket, connection }: GatewayClient, name: string, data: JsonObject): void {
  connection.sequence = (connection.sequence ?? 0) + 1;
  send(socket, { op: 0, s: connection.sequence, t: name, d: data });
}

function authenticate(client: GatewayClient, frame: JsonObject, sessions: Set<string>): void {
  const { socket, connection, sessionId } = client;
  const data = frame.d;

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    socket.close(4002, 'Invalid authentication');

    return;
  }
  if (data.token !== discordToken) {
    socket.close(4004, 'Invalid token');

    return;
  }
  if (frame.op === 6) {
    resume(client, data, sessions);

    return;
  }

  connection.identified = true;
  connection.sessionId = sessionId;
  sessions.add(sessionId);
  dispatch(client, 'READY', {
    v: 10,
    user: { id: discordBotId, username: 'test_bot', bot: true },
    session_id: sessionId,
    resume_gateway_url: 'wss://gateway.discord.gg',
    guilds: [],
  });
}

function resume(client: GatewayClient, data: JsonObject, sessions: Set<string>): void {
  const { socket, connection } = client;

  if (typeof data.session_id !== 'string' || !sessions.has(data.session_id)) {
    socket.close(4009, 'Invalid session');

    return;
  }
  if (typeof data.seq !== 'number' || !Number.isSafeInteger(data.seq) || data.seq < 0) {
    socket.close(4007, 'Invalid sequence');

    return;
  }

  connection.resumed = true;
  connection.sessionId = data.session_id;
  connection.resumeSequence = data.seq;
  connection.sequence = data.seq;
  dispatch(client, 'RESUMED', {});
}

function heartbeat(client: GatewayClient): void {
  client.connection.heartbeats++;
  if (client.dropHeartbeatAcks) {
    client.connection.droppedHeartbeatAcks++;

    return;
  }
  client.connection.heartbeatAcks++;
  send(client.socket, { op: 11, d: null });
}

function accept(socket: WebSocket, state: GatewayState): void {
  const connection: GatewayConnection = {
    active: true,
    identified: false,
    resumed: false,
    sequence: null,
    sessionId: null,
    resumeSequence: null,
    heartbeats: 0,
    heartbeatAcks: 0,
    droppedHeartbeatAcks: 0,
  };

  state.connections.push(connection);

  const client: GatewayClient = {
    socket,
    connection,
    sessionId: `test-session-${state.connections.length}`,
    dropHeartbeatAcks: false,
  };

  state.active.set(socket, client);

  socket.on('error', () => socket.terminate());
  socket.on('close', () => {
    connection.active = false;
    state.active.delete(socket);
  });
  socket.on('message', (bytes) => {
    try {
      const frame = JSON.parse(bytes.toString()) as JsonObject;

      if (frame.op === 1) heartbeat(client);
      else if (frame.op === 2 || frame.op === 6) {
        authenticate(client, frame, state.sessions);
        if (connection.identified) state.identified();
      } else socket.close(4001, 'Unsupported opcode');
    } catch {
      socket.close(4002, 'Invalid frame');
    }
  });
  send(socket, { op: 10, d: { heartbeat_interval: 1000 } });
}

export function createDiscordGatewaySimulator() {
  const server = new WebSocketServer({ noServer: true, maxPayload: 2_000_000 });
  const connections: Array<GatewayConnection> = [];
  const active = new Map<WebSocket, GatewayClient>();
  let resolveIdentification = () => {};
  const identified = new Promise<void>((resolve) => {
    resolveIdentification = resolve;
  });
  const state = {
    connections,
    active,
    sessions: new Set<string>(),
    identified: resolveIdentification,
  };

  server.on('connection', (socket) => accept(socket, state));

  return {
    server,
    connections,
    identified,

    dispatch(name: string, data: JsonObject): void {
      if (
        ![...active.values()].some(
          (client) => client.connection.identified || client.connection.resumed,
        )
      )
        throw new Error('No authenticated Discord gateway connection');
      for (const client of active.values()) {
        if (client.connection.identified || client.connection.resumed) dispatch(client, name, data);
      }
    },

    disconnect(): void {
      for (const socket of active.keys()) socket.terminate();
    },

    requestReconnect(): void {
      for (const socket of active.keys()) send(socket, { op: 7, d: null });
    },

    closeWithCode(code: number): void {
      for (const socket of active.keys()) socket.close(code, 'Test gateway closure');
    },

    dropHeartbeatAcks(): void {
      for (const client of active.values()) client.dropHeartbeatAcks = true;
    },

    close(): Promise<void> {
      const closed = new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });

      for (const socket of server.clients) socket.terminate();

      return closed;
    },
  };
}
