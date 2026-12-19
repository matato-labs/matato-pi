import { Given, Then, When } from '@cucumber/cucumber';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, symlink, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';

import { submitPrompt } from '../../support/bots/fixtures.ts';
import { containsReply } from '../../support/webSocket.ts';
import type { BackendWorld } from './backend.steps.ts';

interface WorkerWorld extends BackendWorld {
  agentDir: string;
  workspace: string;
}

interface ModelRequest {
  tools: Array<{ function: { name: string } }>;
  messages: Array<{ role: string; content: string }>;
}

function nextAction(turn: number, request: ModelRequest) {
  const last = request.messages.at(-1)!;
  if (turn > 0) assert.equal(last.role, 'tool');
  switch (turn) {
    case 0:
      return { name: 'create_bot', args: { name: 'Ranger' } };
    case 1: {
      const { agent } = JSON.parse(last.content) as { agent: { id: number } };
      return { name: 'update_bot', args: { name: 'Explorer', bot_id: String(agent.id) } };
    }
    case 2:
      return {
        name: 'automationCreate',
        args: {
          job_name: 'Daily check',
          schedule: '0 9 * * *',
          user_prompt: 'Check itinerary',
          enabled: false,
        },
      };
    case 3: {
      const { automation } = JSON.parse(last.content) as { automation: { id: number } };
      return { name: 'automationUpdate', args: { id: automation.id, job_name: 'Revised check' } };
    }
    default:
      return;
  }
}

function completion(turn: number, request: ModelRequest) {
  const action = nextAction(turn, request);
  if (!action) return { content: 'Finished MCP changes.' };
  const name = `mcp__matato__${action.name}`;
  assert.ok(
    request.tools.some((tool) => tool.function.name === name),
    `Missing ${name}`,
  );
  return {
    tool_calls: [
      {
        index: 0,
        id: `call_${turn}`,
        type: 'function',
        function: { name, arguments: JSON.stringify(action.args) },
      },
    ],
  };
}

// Only the model is simulated. The backend launches the pinned Pi CLI through its normal RPC path.
function localModel() {
  let turn = 0;
  let fail: (error: Error) => void;
  const failed = new Promise<never>((_, reject) => {
    fail = reject;
  });
  const server = createServer(async (req, res) => {
    try {
      let body = '';
      for await (const part of req) body += part;
      const delta = completion(turn++, JSON.parse(body));
      const choice = {
        index: 0,
        delta: { role: 'assistant', ...delta },
        finish_reason: delta.tool_calls ? 'tool_calls' : 'stop',
      };
      const chunk = {
        id: 'answer',
        object: 'chat.completion.chunk',
        model: 'fixture',
        choices: [choice],
      };
      res
        .writeHead(200, { 'content-type': 'text/event-stream' })
        .end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
    } catch (error) {
      res.writeHead(400).end();
      fail(error instanceof Error ? error : new Error('Model fixture failed'));
    }
  });
  return { server, failed };
}

Given<WorkerWorld>(
  'a real Pi worker with a local model and no MCP configuration',
  async function () {
    const launcher = join(this.bed.root, 'bin', 'pi');
    await unlink(launcher);
    await symlink(resolve('pi-package/node_modules/.bin/pi'), launcher);
    this.agentDir = this.bed.environment.PI_CODING_AGENT_DIR!;
    this.workspace = join(this.bed.environment.HOME!, '.config', 'matato-pi-dev', 'workspace');
    await mkdir(this.agentDir, { recursive: true });
    assert.ok(existsSync(this.workspace));
    assert.ok(!existsSync(join(this.workspace, '.pi', 'mcp.json')));
  },
);

When<WorkerWorld>(
  'the model requests a bot and a disabled automation and renames both',
  { timeout: 30000 },
  async function () {
    const { server, failed } = localModel();
    try {
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      const provider = {
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        api: 'openai-completions',
        apiKey: 'fixture',
        models: [{ id: 'fixture', name: 'Fixture' }],
      };
      await writeFile(
        join(this.agentDir, 'models.json'),
        JSON.stringify({ providers: { local: provider } }),
      );
      const { agent } = await this.bed.json<{ agent: { id: number } }>('/api/ui/agents', {
        method: 'POST',
        json: { name: 'Planner', model: 'local/fixture' },
      });
      const { session } = await this.bed.json<{ session: { id: string } }>('/api/ui/sessions', {
        method: 'POST',
        json: { agent_id: agent.id },
      });
      const events = await this.bed.events(session.id);
      await submitPrompt(
        this.bed,
        session.id,
        'Create and rename a bot and a disabled automation.',
      );
      await Promise.race([
        failed,
        events.waitFor((frame) => containsReply(frame, 'Finished MCP changes.')),
      ]);
    } finally {
      server.close();
      server.closeAllConnections();
    }
  },
);

Then<WorkerWorld>(
  'the API shows both changes and the workspace still has no MCP configuration',
  async function () {
    const { agents } = await this.bed.json<{ agents: Array<{ name: string }> }>('/api/ui/agents');
    assert.deepEqual(agents.map((agent) => agent.name).sort(), ['Explorer', 'Planner']);
    const { automations } = await this.bed.json<{
      automations: Array<{ job_name: string; enabled: boolean }>;
    }>('/api/automations');
    assert.equal(automations.length, 1);
    assert.equal(automations[0].job_name, 'Revised check');
    assert.equal(automations[0].enabled, false);
    assert.ok(!existsSync(join(this.workspace, '.pi', 'mcp.json')));
    assert.ok(!existsSync(join(this.agentDir, 'mcp.json')));
  },
);
