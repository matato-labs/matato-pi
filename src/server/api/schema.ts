import { maxAttachmentBytes, maxAttachmentName, maxAttachments } from '../../shared/attachments.ts';

export const text = { type: 'string' } as const;

export const nullableText = { type: ['string', 'null'] } as const;

export const integer = { type: 'integer' } as const;

export const boolean = { type: 'boolean' } as const;

export const thinking = {
  type: 'string',
  enum: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
};

export type Schema = {
  type?: string | ReadonlyArray<string>;
  properties?: Record<string, Schema>;
  required?: Array<string>;
  additionalProperties?: boolean;
  enum?: Array<string>;
  const?: string | boolean;
  items?: Schema;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  maxItems?: number;
  oneOf?: Array<Schema>;
  anyOf?: Array<Schema>;
  pattern?: string;
};

/**
 * Build an object schema with explicit property and required-field rules.
 * @param properties - Schemas for recognized properties.
 * @param required - Required property names; defaults to none.
 * @param additionalProperties - Whether unlisted properties are allowed; defaults to false.
 * @returns An object schema for Fastify's API validator.
 */
export function object(
  properties: Record<string, Schema>,
  required: Array<string> = [],
  additionalProperties = false,
) {
  return { type: 'object', properties, required, additionalProperties };
}

export const webhookFields = {
  name: { ...text, minLength: 1, maxLength: 120 },
  instructions: { ...text, minLength: 1, maxLength: 8000 },
  enabled: boolean,
};

export const idParams = object({ id: { type: 'string', minLength: 1 } }, ['id']);

export const agentBody = object({
  bot_group_id: { type: ['integer', 'null'], minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
  is_main: boolean,
  name: nullableText,
  instructions: nullableText,
  role: nullableText,
  avatar_ref: nullableText,
  model: nullableText,
  thinking_level: nullableText,
});

const castInteger = {
  anyOf: [{ type: ['integer', 'null'] }, { type: 'string', pattern: '^[+-]?[0-9]+$|^$' }],
};

const castBoolean = {
  anyOf: [{ type: ['boolean', 'null'] }, { type: 'string', enum: ['true', 'false', '1', '0'] }],
};

export const automationBody = object(
  {
    agent_id: castInteger,
    session_id: nullableText,
    job_name: nullableText,
    enabled: castBoolean,
    schedule: nullableText,
    user_prompt: nullableText,
    can_overlap: castBoolean,
  },
  [],
  true,
);

export const commandBody = {
  oneOf: [
    object(
      {
        type: { enum: ['prompt', 'steer', 'follow_up'] },
        message: text,
        attachments: {
          type: 'array',
          maxItems: maxAttachments,
          items: object(
            {
              name: { ...text, minLength: 1, maxLength: maxAttachmentName },
              data: { ...text, minLength: 1, maxLength: Math.ceil(maxAttachmentBytes / 3) * 4 },
            },
            ['name', 'data'],
          ),
        },
      },
      ['type', 'message'],
    ),
    object({ type: { const: 'abort' } }, ['type']),
    object({ type: { const: 'set_model' }, provider: text, modelId: text }, [
      'type',
      'provider',
      'modelId',
    ]),
    object({ type: { const: 'set_thinking_level' }, level: thinking }, ['type', 'level']),
  ],
};

export const responseBody = {
  oneOf: ['value', 'confirmed', 'cancelled'].map((field) =>
    object(
      {
        type: { const: 'extension_ui_response' },
        id: text,
        [field]: field === 'value' ? text : field === 'confirmed' ? boolean : { const: true },
      },
      ['type', 'id', field],
    ),
  ),
};

export const connectionBody = object(
  {
    provider: { enum: ['discord', 'telegram'] },
    bot_token: text,
    allowed_sender_ids: { type: 'array', items: text, maxItems: 1000 },
    target_channel_id: { type: 'string', minLength: 1, maxLength: 200 },
  },
  ['provider', 'allowed_sender_ids'],
);

export const destinationBody = object(
  {
    connection_id: { type: 'integer', minimum: 1 },
    channel_key: { type: 'string', minLength: 1, maxLength: 200 },
    thread_key: { type: 'string', maxLength: 200 },
    guild_key: { type: 'string', maxLength: 200 },
  },
  ['connection_id', 'channel_key'],
);

export const sendBody = object(
  {
    destination: destinationBody,
    text: { type: 'string', minLength: 1, maxLength: 16000 },
    request_key: { type: 'string', minLength: 1, maxLength: 200 },
  },
  ['destination', 'text', 'request_key'],
);

const actionFields: Record<string, Array<string>> = {
  send: ['text'],
  list_guilds: [],
  server_info: [],
  list_channels: [],
  channel_info: [],
  list_roles: [],
  member_info: ['member_id'],
  search_members: ['query', 'limit'],
  fetch_messages: ['limit', 'before'],
  list_pins: [],
  edit: ['external_message_key', 'text'],
  pin: ['external_message_key'],
  unpin: ['external_message_key'],
  delete_message: ['external_message_key'],
  create_thread: ['external_message_key', 'name'],
  add_role: ['member_id', 'role_id'],
  remove_role: ['member_id', 'role_id'],
};

export const actionBody = {
  oneOf: Object.entries(actionFields).map(([action, fields]) =>
    object(
      {
        action: { const: action },
        request_key: { type: 'string', minLength: 1, maxLength: 200 },
        ...Object.fromEntries(
          fields.map((field) => [
            field,
            field === 'limit'
              ? { type: 'integer', minimum: 1, maximum: 50 }
              : { type: 'string', minLength: 1, maxLength: 16000 },
          ]),
        ),
      },
      ['action', ...fields.filter((field) => !['limit', 'before'].includes(field))],
    ),
  ),
};

export const botBody = object(
  {
    bot_ids: { type: 'array', items: text },
    message: text,
    reason: text,
    rework: boolean,
    thread: text,
    in_my_folder: boolean,
    reply: text,
    consult: boolean,
    done_when: text,
  },
  ['bot_ids', 'message'],
);
