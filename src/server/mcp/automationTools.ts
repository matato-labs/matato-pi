import { Type } from 'typebox';

import { apiResult } from './result.ts';
import type { McpTool } from './types.ts';

const id = Type.Integer({ minimum: 1 });
const idSchema = Type.Object({ id }, { additionalProperties: false });
const listSchema = Type.Object({}, { additionalProperties: false });
const fields = {
  job_name: Type.String({ minLength: 1 }),
  schedule: Type.String({
    minLength: 1,
    description: "Five- or six-field cron in the server's configured time zone.",
  }),
  user_prompt: Type.String({
    minLength: 1,
    description:
      "Instructions for each fresh independent run. Runs do not inherit UI messages or previous run history. Successful results enter the bot's standing conversation through a durable turn. Channel bots automatically send the standing conversation's assistant response to their configured target; do not add messageSend for the same output.",
  }),
  enabled: Type.Boolean({ description: 'New jobs default to true; disable only when requested.' }),
  can_overlap: Type.Boolean(),
};
const createSchema = Type.Object(
  {
    ...Type.Partial(Type.Object(fields)).properties,
    job_name: fields.job_name,
    schedule: fields.schedule,
    user_prompt: fields.user_prompt,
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

export const automationTools: Array<McpTool> = [
  {
    name: 'automationList',
    label: 'List automations',
    description:
      'List all matato-pi automations, including IDs and agent associations. Only change jobs requested by the user.',
    parameters: listSchema,
    execute: (_, ctx) => apiResult(ctx, 'GET', 'automations'),
  },
  {
    name: 'automationGet',
    label: 'Get automation',
    description: 'Read one matato-pi automation by ID before changing it.',
    parameters: idSchema,
    execute: ({ id }, ctx) => apiResult(ctx, 'GET', `automations/${id}`),
  },
  {
    name: 'automationCreate',
    label: 'Create automation',
    description:
      "Create a scheduled matato-pi job for the current agent, ENABLED by default. Requires agent context. Each run uses a fresh independent session. Successful results enter this bot's standing conversation through a durable turn. Channel bots automatically deliver the standing conversation's assistant response to their configured target; agent configuration controls execution.",
    parameters: createSchema,
    execute: (args, ctx) =>
      apiResult(ctx, 'POST', 'automations', { enabled: true, ...args, agent_id: ctx.agentId }),
  },
  {
    name: 'automationUpdate',
    label: 'Update automation',
    description:
      'Update only specified fields of one job. Omitted fields, including enabled, stay unchanged. The agent association cannot be changed.',
    parameters: updateSchema,
    execute: ({ id, ...fields }, ctx) => apiResult(ctx, 'PATCH', `automations/${id}`, fields),
  },
  {
    name: 'automationDelete',
    label: 'Delete automation',
    description:
      'Permanently delete one matato-pi automation by ID, only when requested. Does not cancel an already running job.',
    parameters: idSchema,
    execute: ({ id }, ctx) => apiResult(ctx, 'DELETE', `automations/${id}`),
  },
];
