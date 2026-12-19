import { Type } from 'typebox';

import type { JsonObject } from '../../domain/sessions/index.ts';
import { apiResult } from './result.ts';
import type { McpTool } from './types.ts';

const emptySchema = Type.Object({}, { additionalProperties: false });
const createBotSchema = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 120 }),
    avatar_ref: Type.Optional(Type.String()),
    bot_group_id: Type.Optional(Type.Union([Type.Integer({ minimum: 1 }), Type.Null()])),
    is_main: Type.Optional(
      Type.Boolean({ description: 'Change the main bot only when explicitly requested.' }),
    ),
    role: Type.Optional(
      Type.String({ maxLength: 80, description: 'Short responsibility, such as Tech Lead.' }),
    ),
    instructions: Type.Optional(Type.String()),
    model: Type.Optional(Type.String({ description: 'Provider/model ID; omit for host default.' })),
    thinking_level: Type.Optional(
      Type.Union([
        Type.Literal('off'),
        Type.Literal('minimal'),
        Type.Literal('low'),
        Type.Literal('medium'),
        Type.Literal('high'),
        Type.Literal('xhigh'),
        Type.Literal('max'),
      ]),
    ),
  },
  { additionalProperties: false },
);
const updateBotSchema = Type.Object(
  {
    bot_id: Type.Optional(
      Type.String({
        pattern: '^[1-9][0-9]*$',
        description: 'Exact bot ID from list_bots; omit to update yourself.',
      }),
    ),
    name: Type.Optional(createBotSchema.properties.name),
    bot_group_id: createBotSchema.properties.bot_group_id,
    is_main: createBotSchema.properties.is_main,
    role: Type.Optional(Type.Union([createBotSchema.properties.role, Type.Null()])),
    instructions: Type.Optional(Type.String()),
    avatar_ref: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    model: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    thinking_level: Type.Optional(
      Type.Union([createBotSchema.properties.thinking_level, Type.Null()]),
    ),
  },
  { additionalProperties: false },
);
const deleteBotSchema = Type.Object(
  {
    bot_id: Type.Optional(
      Type.String({
        pattern: '^[1-9][0-9]*$',
        description:
          'Exact numeric bot ID; omit to delete yourself, stop your work, and hide your bot. Records and files are retained.',
      }),
    ),
  },
  { additionalProperties: false },
);
const messageSchema = Type.Object(
  {
    bot_ids: Type.Array(Type.String(), { minItems: 1, maxItems: 4, uniqueItems: true }),
    message: Type.String({ minLength: 1, maxLength: 4000 }),
    group_id: Type.Optional(
      Type.String({
        description: 'Unsupported by this host: rooms return an explicit server error.',
      }),
    ),
    reason: Type.Optional(Type.String({ maxLength: 200 })),
    rework: Type.Optional(
      Type.Boolean({
        description: 'Concrete correction, recheck or retry after finished or failed work only.',
      }),
    ),
    thread: Type.Optional(
      Type.Union([Type.Literal('standing'), Type.Literal('new')], {
        default: 'standing',
        description:
          "Both values reuse the recipient bot's permanent conversation and shared history.",
      }),
    ),
    in_my_folder: Type.Optional(Type.Boolean()),
    reply: Type.Optional(
      Type.Union([Type.Literal('resume'), Type.Literal('none')], { default: 'resume' }),
    ),
    consult: Type.Optional(Type.Boolean({ default: false })),
    done_when: Type.Optional(Type.String({ maxLength: 1000 })),
  },
  { additionalProperties: false },
);
const statusSchema = Type.Object(
  {
    id: Type.Optional(
      Type.String({ description: 'Bot message messageId from a receipt, not a conversation ID.' }),
    ),
    wait_ms: Type.Optional(
      Type.Integer({
        minimum: 0,
        maximum: 240_000,
        description: 'Only 0 is supported by this host; omit inside a turn.',
      }),
    ),
  },
  { additionalProperties: false },
);

function query(args: JsonObject) {
  return new URLSearchParams(
    Object.entries(args).map(([key, value]) => [key, String(value)]),
  ).toString();
}

export const botTools: Array<McpTool> = [
  {
    name: 'create_bot',
    label: 'Create bot',
    description:
      'Create an independent, persistent bot with its own instructions and optional model settings. No parent, team or group relationship is required or created. Omitted model settings use host defaults, not your settings. Returns the saved bot and its ID; does not start work. Use send_bot_message to give it a task. On an uncertain failure, use list_bots before retrying to avoid duplicates.',
    parameters: createBotSchema,
    execute: (args, ctx) => apiResult(ctx, 'POST', 'internal/agents', args),
  },
  {
    name: 'update_bot',
    label: 'Update bot',
    description:
      'Update your own saved profile (omit bot_id) or another active bot by exact ID from list_bots. Only specified attributes change. Use an empty instructions string to clear instructions, or null model/thinking_level to restore host defaults. Does not restart or interrupt running work; instructions and model settings apply on the next runtime start. Returns a compact saved profile summary. No automatic retries.',
    parameters: updateBotSchema,
    execute: ({ bot_id, ...fields }, ctx) =>
      apiResult(ctx, 'PATCH', `internal/agents/${bot_id ?? 'self'}`, fields),
  },
  {
    name: 'delete_bot',
    label: 'Delete bot',
    description:
      "Delete a bot only when the user explicitly requests removal. Stops its running and queued work and hides the bot, its conversations, and its automations. All records and files are retained. Accepts an active or archived bot's exact numeric bot_id; omit bot_id to delete yourself, which stops your own work. Do not use for pausing or archiving. No automatic retries. On an uncertain error, confirm the bot is absent before trying again.",
    parameters: deleteBotSchema,
    execute: ({ bot_id }, ctx) => apiResult(ctx, 'DELETE', `internal/agents/${bot_id ?? 'self'}`),
  },
  {
    name: 'list_bots',
    label: 'List bots',
    description:
      "List reachable teammates with exact IDs, team, model and current status. Discover IDs before send_bot_message; a unique reachable display name also resolves, ambiguous names fail. No other conversations' history is exposed.",
    parameters: emptySchema,
    execute: (_, ctx) => apiResult(ctx, 'GET', 'internal/agents'),
  },
  {
    name: 'send_bot_message',
    label: 'Send bot message',
    description:
      'Send existing teammates a question or concrete work request, not transfer ownership. Each teammate has one standing conversation shared by UI messages, bot messages and delivered automation results; work there serializes. Automation runs use fresh independent sessions. Both thread standing and thread new reuse that conversation and its history. Teammates receive your message and harness provenance (Harness bot message #{id}), not a copy of your private history, and use their own model/tools/permissions. After sending all messages END your turn: do not poll or wait, and never call bot_message_status in the same turn. A receipt is not completion; replies return here as Harness bot message result and resume you automatically (reply none is one-way, never awaited and never resumes you). Recipients reply or ask their parent by ending their turn, never sending back to the parent or an ancestor. consult true asks for an answer from existing knowledge, acting on nothing: guidance, not a sandbox. Include exact accessible paths, constraints and done_when; file bytes are NOT automatically transferred. Verify returned outcomes; use rework true for concrete corrections, not thanks or acknowledgements. Never repeat a refused call unchanged. Rooms/group_id, teams and optional approvals are not yet host features.',
    parameters: messageSchema,
    execute: (args, ctx) =>
      apiResult(ctx, 'POST', 'internal/bot-messages', {
        thread: 'standing',
        reply: 'resume',
        consult: false,
        ...args,
      }),
  },
  {
    name: 'bot_message_status',
    label: 'Bot message status',
    description:
      "Read a bot message's status/outcome/result by messageId, or omit id for outstanding messages in this conversation. Starts and changes nothing. Hosted replies resume you automatically: never poll in the sending turn. Use in a later turn when the person asks. Only wait_ms 0 is supported.",
    parameters: statusSchema,
    execute: (args, ctx) => apiResult(ctx, 'GET', `internal/bot-messages?${query(args)}`),
  },
  {
    name: 'list_threads',
    label: 'List threads',
    description:
      "Read your permanent conversation and teammate conversations you messaged, with state and message IDs. Does not start work or change the operator's selected conversation. Mention titles as #Title. No room/team or Chief-of-Staff visibility features are claimed by this host.",
    parameters: emptySchema,
    execute: (_, ctx) => apiResult(ctx, 'GET', 'internal/threads'),
  },
];
