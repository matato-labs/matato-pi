import assert from 'node:assert/strict';

import type { JsonObject } from '../../../src/domain/sessions/index.ts';
import { localTools } from '../../../src/server/mcp/local.ts';
import type { McpContext } from '../../../src/server/mcp/types.ts';

export async function callLocal(
  root: string,
  name: string,
  args: JsonObject,
  signal = new AbortController().signal,
) {
  const tool = localTools.find((tool) => tool.name === name);
  assert(tool, name);

  const result = await tool.execute(args, {
    agentId: 42,
    signal,
    paths: { memory: root, workspace: root },
  } as McpContext);
  const item = result.content[0];
  assert.equal(item.type, 'text');
  if (result.isError) throw new Error(item.text);
  return item.text;
}
