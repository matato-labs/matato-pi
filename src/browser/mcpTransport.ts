import type { Transport as McpTransport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage as McpMessage } from '@modelcontextprotocol/sdk/types.js';

import type { JsonObject, JsonValue } from '../domain/sessions/index.ts';

export type { McpMessage };

export type McpConnection = {
  connect(transport: McpTransport): Promise<void>;
  close(): Promise<void>;
};

export function createMcpTransport(connection: McpConnection) {
  let sequence = 0;
  let closed = false;
  let uncertain = false;
  let pending:
    | { id: number; resolve: (result: JsonValue) => void; reject: (error: Error) => void }
    | undefined;

  function assertReady(): void {
    if (closed || uncertain) throw new Error('Browser MCP admission closed or uncertain');
    if (pending) throw new Error('Browser MCP operation already active');
  }

  function fail(): void {
    uncertain = true;
    pending?.reject(new Error('Uncertain browser MCP operation; no replay'));
    pending = undefined;
  }

  const transport: McpTransport = {
    async start() {},
    async close() {
      closed = true;
      fail();
      transport.onclose?.();
    },
    async send(message) {
      if (!('id' in message) || message.id === undefined) return;
      if ('method' in message) {
        fail();
        return;
      }
      if (!pending || pending.id !== message.id) return; // Late replies never trigger replay.
      const entry = pending;
      pending = undefined;
      if (!('result' in message)) {
        uncertain = true;
        entry.reject(new Error('Uncertain browser MCP response; no replay'));
      } else {
        entry.resolve(message.result as JsonObject);
      }
    },
  };

  async function request(method: string, params: JsonObject = {}): Promise<JsonValue> {
    assertReady();
    const id = ++sequence;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<JsonValue>((resolve, reject) => {
        pending = { id, resolve, reject };
        timer = setTimeout(fail, 15000).unref();
        if (!transport.onmessage) throw new Error('Browser MCP transport not connected');
        transport.onmessage({ jsonrpc: '2.0', id, method, params });
      });
    } catch (error) {
      fail();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    connect: () => connection.connect(transport),
    request,
    assertReady,
    fail,
    failPending: () => {
      if (pending) fail();
    },
    initialized: () =>
      transport.onmessage?.({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    async close() {
      closed = true;
      fail();
      await connection.close();
    },
  };
}
