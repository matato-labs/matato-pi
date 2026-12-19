import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Given, Then, When, type DataTable } from '@cucumber/cucumber';
import assert from 'node:assert/strict';

import type { JsonObject } from '../../../src/domain/sessions/types.ts';
import type { Automation as StoredAutomation } from '../../../src/domain/automations/index.ts';
import { createConversation } from '../../support/conversation.ts';
import { connectMcp, toolText, type ToolResult } from '../../support/pi/mcp.ts';
import type { BackendWorld } from './backend.steps.ts';

interface Tool {
  name: string;
  inputSchema: { type: string; required?: Array<string>; properties: JsonObject };
}

interface Registration {
  url: string;
  headers: Record<string, string>;
  exposure: string;
}

type Automation = Omit<StoredAutomation, 'inserted_at' | 'updated_at'>;
type Bot = { id: number; name: string };
type Bots = { bots: Array<{ id: string; name: string }> };

interface McpWorld extends BackendWorld {
  mcp: Awaited<ReturnType<typeof connectMcp>>;
  tools: Array<Tool>;
  bot: Bot;
  job: Automation;
}

Given<McpWorld>('a Pi worker with a live MCP bridge credential', async function () {
  this.mcp = await connectMcp(this.bed);
});

When<McpWorld>(
  'Pi initializes MCP protocol {string} and sends initialized',
  async function (protocolVersion: string) {
    const result = await this.mcp.rpc<{ protocolVersion: string; capabilities: JsonObject }>(
      'initialize',
      {
        protocolVersion,
        capabilities: {},
        clientInfo: { name: 'test-pi', version: '1' },
      },
    );
    assert.equal(result.protocolVersion, protocolVersion);
    assert.ok(result.capabilities.tools);
    const response = await this.mcp.post({ method: 'notifications/initialized', params: {} });
    assert.equal(response.status, 202);
    assert.equal(await response.text(), '');
  },
);

Then<McpWorld>(
  'MCP discovery exposes these Pi tools with their required and optional arguments:',
  async function (table: DataTable) {
    const { tools } = await this.mcp.rpc<{ tools: Array<Tool> }>('tools/list');
    this.tools = tools;
    const expected = table.hashes();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), expected.map((row) => row.name).sort());
    for (const { name, required, optional } of expected) {
      const schema = tools.find((tool) => tool.name === name)!.inputSchema;
      assert.equal(schema.type, 'object', name);
      assert.deepEqual(
        [...(schema.required ?? [])].sort(),
        required.split(' ').filter(Boolean).sort(),
        name,
      );
      assert.deepEqual(
        Object.keys(schema.properties).sort(),
        `${required} ${optional}`.split(' ').filter(Boolean).sort(),
        name,
      );
    }
  },
);

async function registerExtension({ bed, mcp }: McpWorld) {
  const path = new URL('../../../pi-package/extensions/mcp.ts', import.meta.url);
  const extension: {
    default(api: { registerMcpServer(name: string, config: Registration): void }): void;
  } = await import(path.href);
  const registered: Array<Registration> = [];
  const original = process.env;
  try {
    process.env = {
      ...original,
      PORT: new URL(bed.url).port,
      MATATO_PI_SESSION_ID: mcp.session.id,
      MATATO_PI_BRIDGE_TOKEN: mcp.token,
    };
    extension.default({
      registerMcpServer(name, config) {
        assert.equal(name, 'matato');
        registered.push(config);
      },
    });
  } finally {
    process.env = original;
  }
  return registered;
}

Then<McpWorld>(
  'the Pi MCP extension automatically registers the discovered tools and can list bots',
  async function () {
    const [config] = await registerExtension(this);
    assert.equal(config.exposure, 'direct');
    const client = new Client({ name: 'matato-test', version: '1' });
    try {
      await client.connect(
        new StreamableHTTPClientTransport(new URL(config.url), {
          requestInit: { headers: config.headers },
        }),
      );
      const { tools } = await client.listTools();
      assert.deepEqual(tools.map((t) => t.name).sort(), this.tools.map((t) => t.name).sort());
      const peer = await createConversation(this.bed, { name: 'Researcher' });
      const result = await client.callTool({ name: 'list_bots', arguments: {} });
      const { bots } = JSON.parse(toolText(result as ToolResult)) as Bots;
      assert.equal(bots.find((bot) => bot.id === String(peer.agent.id))?.name, peer.agent.name);
    } finally {
      await client.close();
    }
  },
);

When<McpWorld>('Pi calls create_bot for {string}', async function (name: string) {
  const { agent } = await this.mcp.json<{ agent: Bot }>('create_bot', { name });
  assert.equal(agent.name, name);
  assert.notEqual(agent.id, this.mcp.agent.id);
  this.bot = agent;
});

When<McpWorld>('Pi calls update_bot to rename that bot to {string}', async function (name: string) {
  const { agent } = await this.mcp.json<{ agent: Bot }>('update_bot', {
    bot_id: String(this.bot.id),
    name,
  });
  assert.equal(agent.id, this.bot.id);
  assert.equal(agent.name, name);
});

Then<McpWorld>('list_bots contains the same bot named {string}', async function (name: string) {
  const { bots } = await this.mcp.json<Bots>('list_bots');
  assert.equal(bots.find((bot) => bot.id === String(this.bot.id))?.name, name);
});

When<McpWorld>('Pi creates a disabled MCP automation', async function () {
  const fields = {
    job_name: 'Trip reminder',
    schedule: '0 9 * * *',
    user_prompt: 'Check the itinerary.',
    enabled: false,
  };
  const { automation } = await this.mcp.json<{ automation: Automation }>(
    'automationCreate',
    fields,
  );
  this.job = {
    ...fields,
    id: automation.id,
    agent_id: this.mcp.agent.id,
    can_overlap: false,
    session_id: '[redacted]',
  };
  assert.deepEqual(automation, this.job);
});

Then<McpWorld>('automationGet returns that automation for the calling bot', async function () {
  assert.deepEqual(await this.mcp.json('automationGet', { id: this.job.id }), {
    automation: this.job,
  });
  assert.deepEqual(await this.bed.json(`/api/automations/${this.job.id}`), {
    automation: { ...this.job, session_id: this.mcp.session.id },
  });
});

When<McpWorld>('Pi updates the MCP automation name to {string}', async function (name: string) {
  const result = await this.mcp.json('automationUpdate', { id: this.job.id, job_name: name });
  this.job.job_name = name;
  assert.deepEqual(result, { automation: this.job });
});

Then<McpWorld>('automationList contains only the edited automation', async function () {
  assert.deepEqual(await this.mcp.json('automationList'), { automations: [this.job] });
});

When<McpWorld>('Pi deletes the MCP automation', async function () {
  assert.match(await this.mcp.call('automationDelete', { id: this.job.id }), /deleted/i);
});

Then<McpWorld>('automationList is empty', async function () {
  assert.deepEqual(await this.mcp.json('automationList'), { automations: [] });
});

Then<McpWorld>('Pi cannot replay a webhook creation after losing its response', async function () {
  const request = {
    id: 8,
    method: 'tools/call',
    params: {
      name: 'webhookCreate',
      arguments: { name: 'Intake', instructions: 'Inspect incoming events.' },
    },
  };
  const headers = { 'x-matato-pi-client': 'edec3029-b295-4215-8e65-291db2e690d2' };
  const first = await this.mcp.post(request, headers);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('cache-control'), 'no-store');
  await first.body?.cancel();

  const duplicate = await this.mcp.post(request, headers);
  const { result } = (await duplicate.json()) as { result: ToolResult };
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /repeated call ID/);
  const { webhooks } = await this.mcp.json<{ webhooks: Array<{ id: string; name: string }> }>(
    'webhookList',
  );
  assert.equal(webhooks.length, 1);
  assert.equal(webhooks[0].name, 'Intake');
  assert.ok(!('token' in webhooks[0]));
  await this.mcp.call('webhookDelete', { id: webhooks[0].id });
});

Then<McpWorld>('MCP rejects unsafe arguments before dispatch', async function () {
  for (const [name, args] of [
    ['getSecret', { key: true }],
    ['channelAction', { action: 'send' }],
    ['browser_click', { target: 'item', selector: 'body' }],
    ['memoryMutate', { path: 'bots/other/a.md', oldText: '', newText: 'text' }],
    ['not_a_tool', {}],
  ] as const) {
    const result = await this.mcp.rpc<ToolResult>('tools/call', { name, arguments: args });
    assert.equal(result.isError, true, name);
    assert.ok(!JSON.stringify(result).includes(this.mcp.token));
  }
});

async function denied({ mcp }: McpWorld, status: number, headers: Record<string, string> = {}) {
  const response = await mcp.post({ id: 1, method: 'tools/list' }, headers);
  assert.equal(response.status, status, await response.text());
}

Then<McpWorld>('MCP rejects automation creation with a forged agent ID', async function () {
  const other = await createConversation(this.bed, { name: 'Other owner' });
  const result = await this.mcp.rpc<ToolResult>('tools/call', {
    name: 'automationCreate',
    arguments: {
      job_name: 'Forged reminder',
      schedule: '0 9 * * *',
      user_prompt: 'Send a reminder.',
      enabled: false,
      agent_id: other.agent.id,
    },
  });
  assert.equal(result.isError, true);
  assert.equal(result.content[0].type, 'text');
  assert.deepEqual(await this.bed.json('/api/automations'), { automations: [] });
});

Then<McpWorld>('MCP denies access without a bridge credential', async function () {
  await denied(this, 401, { authorization: '' });
});

Then<McpWorld>("MCP denies access with another bot's session header", async function () {
  const { session } = await createConversation(this.bed, { name: 'Another bot' });
  await denied(this, 403, { 'x-matato-pi-session': session.id });
});

When<McpWorld>('the backend restarts after accepting the MCP credential', async function () {
  await this.mcp.rpc('tools/list');
  await this.bed.restart();
});

Then<McpWorld>('MCP denies access with the expired credential', async function () {
  await denied(this, 401);
});
