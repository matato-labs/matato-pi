import { Type } from 'typebox';

import { automationTools } from './automationTools.ts';
import { botTools } from './botTools.ts';
import { browserTools } from './browserTools.ts';
import { channelTools } from './channelTools.ts';
import { localTools } from './local.ts';
import { apiResult } from './result.ts';
import { message, type McpTool } from './types.ts';
import { webhookTools } from './webhookTools.ts';

const secret: McpTool = {
  name: 'getSecret',
  label: 'Get secret',
  description:
    'Read one native-store secret by exact key. The full plaintext value enters model context and may persist in transcripts. Do not repeat the value in user replies. No secret listing is available.',
  parameters: Type.Object(
    {
      key: Type.String({
        minLength: 1,
        description:
          'Exact secret name, from 1 to 255 characters. Spaces and Unicode are preserved.',
      }),
    },
    { additionalProperties: false },
  ),
  async execute(args, ctx) {
    const response = await ctx.request('POST', 'internal/secrets/get', args);
    // Never truncate a secret or return it as structured metadata.
    return response.ok
      ? message(await response.text())
      : message('Secret request failed. No retry was made.', true);
  },
};

const decision: McpTool = {
  name: 'decide',
  label: 'Request decision',
  description:
    'Ask the configured decision provider to choose from the given options. Do not include secrets.',
  parameters: Type.Object(
    { question: Type.String(), options: Type.Array(Type.String(), { maxItems: 50 }) },
    { additionalProperties: false },
  ),
  execute: (args, ctx) => apiResult(ctx, 'POST', 'decisions', args),
};

export const tools = [
  ...automationTools,
  ...botTools,
  ...browserTools,
  ...channelTools,
  ...localTools,
  secret,
  ...webhookTools,
  decision,
];
