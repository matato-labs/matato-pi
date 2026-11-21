import { expect, test, vi } from 'vitest';

import {
  createMcpTransport,
  type McpConnection,
  type McpMessage,
} from '../../src/browser/mcpTransport.ts';

// The external boundary is the public MCP transport, not Playwright internals.
test('a deadline permanently closes admission and ignores late replies without replay', async () => {
  vi.useFakeTimers();
  const requests: Array<McpMessage> = [];
  let reply!: (message: McpMessage) => Promise<void>;
  const connection: McpConnection = {
    async connect(transport) {
      transport.onmessage = (message) => {
        requests.push(message);
      };
      reply = (message) => transport.send(message);
      await transport.start();
    },
    async close() {},
  };
  const transport = createMcpTransport(connection);
  try {
    await transport.connect();
    const operation = transport.request('tools/call', {
      name: 'browser_navigate',
      arguments: { url: 'http://fixture.invalid' },
    });
    const rejected = expect(operation).rejects.toThrow(/Uncertain/);
    await vi.advanceTimersByTimeAsync(15000);
    await rejected;

    await expect(transport.request('tools/list')).rejects.toThrow(/uncertain/);
    await reply({ jsonrpc: '2.0', id: requests[0].id, result: { content: [] } });
    await expect(transport.request('tools/list')).rejects.toThrow(/uncertain/);
    expect(requests).toHaveLength(1);
  } finally {
    await transport.close();
    vi.useRealTimers();
  }
});
