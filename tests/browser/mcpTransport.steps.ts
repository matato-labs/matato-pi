import { mock } from 'node:test';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { expect } from 'expect';

import {
  createMcpTransport,
  type McpConnection,
  type McpMessage,
} from '../../src/browser/mcpTransport.ts';

type DeadlineWorld = {
  requests: Array<McpMessage>;
  reply: (message: McpMessage) => Promise<void>;
  transport: ReturnType<typeof createMcpTransport>;
  outcome: Promise<void | Error>;
};

Given('a connected browser MCP transport', async function (this: DeadlineWorld) {
  mock.timers.enable({ apis: ['setTimeout'] });
  this.requests = [];
  const connection: McpConnection = {
    connect: async (transport) => {
      transport.onmessage = (message) => {
        this.requests.push(message);
      };
      this.reply = (message) => transport.send(message);
      await transport.start();
    },
    async close() {},
  };
  this.transport = createMcpTransport(connection);
  await this.transport.connect();
});

When(
  'browser navigation receives no reply for {int} seconds',
  function (this: DeadlineWorld, seconds: number) {
    const operation = this.transport.request('tools/call', {
      name: 'browser_navigate',
      arguments: { url: 'http://fixture.invalid' },
    });
    this.outcome = operation.then(
      () => {},
      (error: Error) => error,
    );
    mock.timers.tick(seconds * 1000);
  },
);

Then('the navigation outcome is uncertain', async function (this: DeadlineWorld) {
  const error = await this.outcome;
  expect(error).toBeInstanceOf(Error);
  expect(error).toHaveProperty('message', expect.stringMatching(/Uncertain/));
});

Then('the browser MCP transport refuses to list tools', async function (this: DeadlineWorld) {
  await expect(this.transport.request('tools/list')).rejects.toThrow(/uncertain/);
});

When('the original navigation reply arrives', async function (this: DeadlineWorld) {
  const request = this.requests[0];
  if (!('id' in request) || request.id === undefined) throw new Error('Expected a request ID');
  await this.reply({ jsonrpc: '2.0', id: request.id, result: { content: [] } });
});

Then('only one browser MCP request was sent', function (this: DeadlineWorld) {
  expect(this.requests).toHaveLength(1);
});

After({ tags: '@browserMcpDeadline' }, async function (this: DeadlineWorld) {
  mock.timers.reset();
  await this.transport?.close();
});
