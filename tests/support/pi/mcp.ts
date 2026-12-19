import assert from 'node:assert/strict';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { JsonObject } from '../../../src/domain/sessions/types.ts';
import { submitPrompt } from '../bots/fixtures.ts';
import { createConversation } from '../conversation.ts';
import type { TestBed } from '../testBed.ts';
import { containsReply } from '../webSocket.ts';

// Pass the live worker credential to the test client without adding it to the mock Pi logs.
function captureCredential(bed: TestBed) {
  const launcher = join(bed.root, 'bin', process.platform === 'win32' ? 'pi.cmd' : 'pi');
  const script = readFileSync(launcher, 'utf8');
  const credential = join(bed.root, 'mcp-credential');
  const probe = `import {writeFileSync} from 'node:fs';
    const token = process.env.MATATO_PI_BRIDGE_TOKEN;
    if (token) writeFileSync(${JSON.stringify(credential)}, token, {mode: 0o600});`;
  const preload = join(bed.root, 'credential.mjs');
  writeFileSync(preload, probe);
  writeFileSync(
    launcher,
    script.replace(/(['"])--experimental-strip-types\1/, `$& --import "${preload}"`),
  );

  return () => {
    const token = readFileSync(credential, 'utf8');
    unlinkSync(credential);
    writeFileSync(launcher, script);
    return token;
  };
}

export async function connectMcp(bed: TestBed) {
  const takeCredential = captureCredential(bed);
  const { agent, session } = await createConversation(bed);
  const events = await bed.events(session.id);
  bed.pi.configure({ turns: [{ text: 'Ready for MCP.' }] });
  await submitPrompt(bed, session.id);
  await events.waitFor((frame) => containsReply(frame, 'Ready for MCP.'));
  const token = takeCredential();
  let sequence = 0;

  function post(json: JsonObject, headers: Record<string, string> = {}) {
    return bed.request('/api/internal/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'x-matato-pi-session': session.id,
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-11-25',
        ...headers,
      },
      json: { jsonrpc: '2.0', ...json },
    });
  }

  async function rpc<T>(method: string, params: JsonObject = {}) {
    const id = ++sequence;
    const response = await post({ id, method, params });
    const body = await response.text();
    assert.equal(response.status, 200, body);
    assert.equal(response.headers.get('mcp-session-id'), null);
    assert.match(response.headers.get('content-type') ?? '', /^application\/json/);
    const reply = JSON.parse(body) as {
      jsonrpc: string;
      id: number;
      result: T;
      error?: JsonObject;
    };
    assert.equal(reply.jsonrpc, '2.0');
    assert.equal(reply.id, id);
    assert.equal(reply.error, undefined);
    return reply.result;
  }

  async function call(name: string, args: JsonObject = {}) {
    const result = await rpc<ToolResult>('tools/call', { name, arguments: args });
    return toolText(result);
  }

  async function json<T>(name: string, args: JsonObject = {}) {
    return JSON.parse(await call(name, args)) as T;
  }

  return { agent, session, token, post, rpc, call, json };
}

export interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}

export function toolText(result: ToolResult) {
  assert.ok(!result.isError, JSON.stringify(result.content));
  assert.equal(result.content.length, 1);
  const [item] = result.content;
  assert.equal(item.type, 'text');
  assert.equal(typeof item.text, 'string');
  return item.text;
}
