import { Type } from 'typebox';

import { apiResult } from './result.ts';
import type { McpTool } from './types.ts';

const id = Type.String({ format: 'uuid' });
const idSchema = Type.Object({ id }, { additionalProperties: false });
const listSchema = Type.Object({}, { additionalProperties: false });
const fields = {
  name: Type.String({ minLength: 1, maxLength: 120 }),
  instructions: Type.String({ minLength: 1, maxLength: 8000 }),
  enabled: Type.Boolean(),
};
const createSchema = Type.Object(
  {
    ...fields,
    enabled: Type.Optional(fields.enabled),
  },
  { additionalProperties: false },
);
const updateSchema = Type.Object(
  {
    id,
    ...Type.Partial(Type.Object(fields)).properties,
  },
  { additionalProperties: false },
);

export const webhookTools: Array<McpTool> = [
  {
    name: 'webhookList',
    label: 'List webhooks',
    description:
      "List only the current bot's webhooks, including IDs, instructions, enabled state and event paths. Tokens cannot be retrieved.",
    parameters: listSchema,
    execute: (_, ctx) => apiResult(ctx, 'GET', 'internal/webhooks'),
  },
  {
    name: 'webhookCreate',
    label: 'Create webhook',
    description:
      'Create an enabled-by-default webhook for the authenticated current bot. Returns event_path and a one-time bearer token. The token enters model context and transcripts; do not repeat it in replies or logs. Only create when requested. No automatic retries.',
    parameters: createSchema,
    execute: (args, ctx) => apiResult(ctx, 'POST', 'internal/webhooks', { enabled: true, ...args }),
  },
  {
    name: 'webhookUpdate',
    label: 'Update webhook',
    description:
      "Update only specified fields of the current bot's webhook. Ownership cannot change. List first; preserve unrelated fields.",
    parameters: updateSchema,
    execute: ({ id, ...fields }, ctx) => apiResult(ctx, 'PATCH', `internal/webhooks/${id}`, fields),
  },
  {
    name: 'webhookDelete',
    label: 'Delete webhook',
    description:
      "Permanently delete the current bot's webhook only when requested. Revokes ingress; already queued events are not cancelled.",
    parameters: idSchema,
    execute: ({ id }, ctx) => apiResult(ctx, 'DELETE', `internal/webhooks/${id}`),
  },
  {
    name: 'webhookRotate',
    label: 'Rotate webhook token',
    description:
      "Immediately revoke the current bot's old webhook token and return event_path and a one-time replacement. The token enters model context and transcripts. Do not repeat it in replies or logs. Rotate only when requested; never automatically retry.",
    parameters: idSchema,
    execute: ({ id }, ctx) => apiResult(ctx, 'POST', `internal/webhooks/${id}/rotate`, {}),
  },
];
