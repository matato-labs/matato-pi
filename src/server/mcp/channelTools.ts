import { Type } from 'typebox';
import { Value } from 'typebox/value';

import { apiResult } from './result.ts';
import { message, type McpTool } from './types.ts';

const statusSchema = Type.Object(
  {
    id: Type.Optional(
      Type.Integer({ minimum: 1, description: 'Delivery receipt ID from channelAction.' }),
    ),
  },
  { additionalProperties: false },
);
const messageId = Type.String({ pattern: '^[0-9]{1,20}$' });
const limit = Type.Optional(Type.Integer({ minimum: 1, maximum: 50 }));
const actionVariants = Type.Union([
  Type.Object(
    { action: Type.Literal('send'), text: Type.String({ minLength: 1, maxLength: 4000 }) },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Union([
        Type.Literal('list_guilds'),
        Type.Literal('server_info'),
        Type.Literal('list_channels'),
        Type.Literal('channel_info'),
        Type.Literal('list_roles'),
        Type.Literal('list_pins'),
      ]),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { action: Type.Literal('fetch_messages'), limit, before: Type.Optional(messageId) },
    { additionalProperties: false },
  ),
  Type.Object(
    { action: Type.Literal('member_info'), member_id: messageId },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal('search_members'),
      query: Type.String({ minLength: 1, maxLength: 100 }),
      limit,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal('edit'),
      external_message_key: messageId,
      text: Type.String({ minLength: 1, maxLength: 2000 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Union([
        Type.Literal('pin'),
        Type.Literal('unpin'),
        Type.Literal('delete_message'),
      ]),
      external_message_key: messageId,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Literal('create_thread'),
      external_message_key: messageId,
      name: Type.String({ minLength: 1, maxLength: 100 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      action: Type.Union([Type.Literal('add_role'), Type.Literal('remove_role')]),
      member_id: messageId,
      role_id: messageId,
    },
    { additionalProperties: false },
  ),
]);

// Provider converters require a root object; validate action-specific fields before dispatch.
const actionSchema = Type.Object(
  {
    action: Type.Union([
      Type.Literal('send'),
      Type.Literal('list_guilds'),
      Type.Literal('server_info'),
      Type.Literal('list_channels'),
      Type.Literal('channel_info'),
      Type.Literal('list_roles'),
      Type.Literal('list_pins'),
      Type.Literal('fetch_messages'),
      Type.Literal('member_info'),
      Type.Literal('search_members'),
      Type.Literal('edit'),
      Type.Literal('pin'),
      Type.Literal('unpin'),
      Type.Literal('delete_message'),
      Type.Literal('create_thread'),
      Type.Literal('add_role'),
      Type.Literal('remove_role'),
    ]),
    text: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 4000,
        description: 'Required for send or edit (edit: at most 2000 characters).',
      }),
    ),
    external_message_key: Type.Optional(messageId),
    member_id: Type.Optional(messageId),
    role_id: Type.Optional(messageId),
    name: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
    query: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
    limit,
    before: Type.Optional(messageId),
  },
  { additionalProperties: false },
);

const destinationsSchema = Type.Object({}, { additionalProperties: false });
const destinationSchema = Type.Object(
  {
    connection_id: Type.Integer({ minimum: 1 }),
    channel_key: Type.String({ minLength: 1, maxLength: 200 }),
    thread_key: Type.Optional(Type.String({ maxLength: 200 })),
    guild_key: Type.Optional(Type.String({ maxLength: 200 })),
  },
  { additionalProperties: false },
);
const sendSchema = Type.Object(
  {
    destination: destinationSchema,
    text: Type.String({ minLength: 1, maxLength: 4000 }),
  },
  { additionalProperties: false },
);
const receiptSchema = Type.Object(
  { id: Type.Integer({ minimum: 1 }) },
  { additionalProperties: false },
);

export const channelTools: Array<McpTool> = [
  {
    name: 'channelStatus',
    label: 'Channel status',
    description:
      "Read this session's channel binding, explicit destination (to resolve 'here') and supported native actions, or a native delivery receipt's state by id. Requires a bound session; use messageDestinations and messageSend for explicit sending from any session.",
    parameters: statusSchema,
    execute: ({ id }, ctx) =>
      apiResult(
        ctx,
        'GET',
        id === undefined ? 'internal/channel-status' : `internal/channel-status?id=${id}`,
      ),
  },
  {
    name: 'channelAction',
    label: 'Channel action',
    description:
      "Native platform actions only in this session's exact host-derived binding. Check channelStatus for configured action names first. send/edit require text; edit/pin/unpin/delete_message/create_thread require external_message_key; create_thread also requires name; member_info requires member_id; search_members requires query; add_role/remove_role require member_id and role_id. Omit fields unrelated to the selected action. list_guilds and list_channels return only the bound guild/channel; members and roles are policy-scoped. REST mutations require configured permission and return admission receipts, not proof of delivery. Never supply a destination, guild, token, URL or filesystem path. No automatic retries; inspect status after ambiguity.",
    parameters: actionSchema,
    execute: async (args, ctx) => {
      if (!Value.Check(actionVariants, args))
        return message('Invalid channel action parameters.', true);
      return apiResult(ctx, 'POST', 'internal/channel-actions', {
        ...args,
        request_key: ctx.requestId,
      });
    },
  },
  {
    name: 'messageDestinations',
    label: 'Message destinations',
    description:
      'Discover verified, server-allowlisted destinations for explicit sending. Returns connection_id, provider, label, channel_key, guild_key and thread_key. Requires bridge credentials only, not a session or profile. Resolve ambiguity with the user; never guess IDs or omit a selected thread.',
    parameters: destinationsSchema,
    execute: (_, ctx) => apiResult(ctx, 'GET', 'internal/message-destinations'),
  },
  {
    name: 'messageSend',
    label: 'Send message',
    description:
      'Send text to an explicit verified destination from messageDestinations or channelStatus. Works in bot conversations with bridge credentials. Channel bots automatically deliver ordinary assistant replies and automation output to their bound target; do not use this tool to duplicate that output. Use explicit sends only when requested for a different destination. Preserve connection/channel/guild/thread fields exactly. Returns {id,state}, an admission receipt, not proof of delivery; the tool result is not auto-forwarded. The MCP client and request ID supply request identity; never invent a request key. No automatic retries. After ambiguity inspect messageStatus with the known receipt ID; otherwise reconcile before sending again, since a new tool call can duplicate delivery.',
    parameters: sendSchema,
    execute: (args, ctx) =>
      apiResult(ctx, 'POST', 'internal/message-send', { ...args, request_key: ctx.requestId }),
  },
  {
    name: 'messageStatus',
    label: 'Message status',
    description:
      'Read an explicit message delivery receipt {id,state} by ID from messageSend. Requires bridge credentials only. Uncertain means delivery may have occurred, not permission to retry.',
    parameters: receiptSchema,
    execute: ({ id }, ctx) => apiResult(ctx, 'GET', `internal/message-status?id=${id}`),
  },
];
