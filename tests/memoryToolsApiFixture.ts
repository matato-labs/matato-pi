import { build } from 'esbuild';

import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { vi } from 'vitest';

import type { MemoryRecord } from '../src/domain/memory/index.js';

import { memoryApiFixture, type MemoryCallerFixture } from './memoryApiFixture.js';

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError: boolean };
type Tool<Input> = { execute(id: string, input: Input): Promise<ToolResult> };
type MemoryTools = {
  memoryCreateTool: Tool<{ text: string; scope?: 'private' | 'global' }>;
  memorySearchTool: Tool<{ query?: string }>;
  memoryUpdateTool: Tool<{ reference: number; text: string }>;
  memoryDeleteTool: Tool<{ reference: number }>;
};
type CompiledMemory = { createMemoryTools(): MemoryTools };

export function toolReceipt<Result>(result: ToolResult): Result {
  return JSON.parse(result.content[0].text) as Result;
}

export async function memoryToolsApiFixture() {
  const fixture = await memoryApiFixture();
  const compiled = join(fixture.root, 'memory.mjs');

  await build({
    entryPoints: ['pi-package/extensions/memory.ts'],
    outfile: compiled,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
  });

  const extension = (await import(
    /* @vite-ignore */ pathToFileURL(compiled).href
  )) as CompiledMemory;
  const requests: Array<{ method: string; url: string; status: number }> = [];

  fixture.app.server.on('request', (request, response) => {
    response.on('finish', () => {
      requests.push({
        method: request.method ?? '',
        url: request.url ?? '',
        status: response.statusCode,
      });
    });
  });

  const address = await fixture.app.listen({ host: '127.0.0.1', port: 0 });

  vi.stubEnv('PORT', new URL(address).port);

  const connect = (caller: MemoryCallerFixture) => {
    vi.stubEnv('MATATO_PI_SESSION_ID', caller.session.id);
    vi.stubEnv('MATATO_PI_AGENT_ID', String(caller.agent.id));
    vi.stubEnv('MATATO_PI_BRIDGE_TOKEN', caller.headers().authorization.slice('Bearer '.length));

    return extension.createMemoryTools();
  };
  const stored = () =>
    fixture.database.sqlite
      .prepare<Array<never>, MemoryRecord>('SELECT * FROM bot_memory ORDER BY id')
      .all();

  return { ...fixture, connect, requests, stored };
}

export async function searchToolMemory(tools: MemoryTools, query: string) {
  const response = await tools.memorySearchTool.execute('lookup', { query });
  const receipt = toolReceipt<{ memories: Array<MemoryRecord & { reference: number }> }>(response);

  return { response, memories: receipt.memories };
}
