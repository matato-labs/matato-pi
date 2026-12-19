import type { TObject } from 'typebox';

import type { JsonObject } from '../../domain/sessions/index.ts';
import type { applicationPaths } from '../paths.ts';

export type McpContext = {
  redact(text: string): string;
  paths: ReturnType<typeof applicationPaths>;
  sessionId: string;
  agentId: number | null;
  signal: AbortSignal;
  requestId: string;
  request(method: string, path: string, body?: object): Promise<Response>;
};

export type McpResult = {
  content: Array<
    { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
  >;
  isError?: boolean;
};

export type McpTool = {
  name: string;
  label: string;
  description: string;
  parameters: TObject;
  execute(args: JsonObject, context: McpContext): Promise<McpResult>;
};

export function message(text: string, isError = false): McpResult {
  return { content: [{ type: 'text', text }], isError };
}
