import { Ajv } from 'ajv';

import { isBrowserKey, type BrowserClientMessage } from '../../shared/browser.ts';
import type { JsonObject } from '../../domain/sessions/index.ts';

const text = { type: 'string', minLength: 1, maxLength: 128 };
const number = { type: 'number' };
const scope = {
  browserId: text,
  generation: text,
  targetId: text,
  sequence: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
};

function object(properties: JsonObject, required = Object.keys(properties)): JsonObject {
  return { type: 'object', properties, required, additionalProperties: false };
}

function message(
  type: string,
  properties: JsonObject = {},
  optional: Array<string> = [],
): JsonObject {
  return object({ type: { const: type }, ...properties }, [
    'type',
    ...Object.keys(properties).filter((key) => !optional.includes(key)),
  ]);
}

const coordinates = {
  x: { type: 'number', minimum: 0, exclusiveMaximum: 1280 },
  y: { type: 'number', minimum: 0, exclusiveMaximum: 720 },
};
const input = {
  oneOf: [
    object({
      kind: { const: 'pointer' },
      action: { enum: ['move', 'down', 'up', 'cancel'] },
      ...coordinates,
      button: { enum: ['left', 'right'] },
    }),
    object({
      kind: { const: 'scroll' },
      ...coordinates,
      deltaX: { type: 'number', minimum: -1440, maximum: 1440 },
      deltaY: { type: 'number', minimum: -1440, maximum: 1440 },
    }),
    object({
      kind: { const: 'key' },
      action: { enum: ['down', 'up'] },
      key: { type: 'string', minLength: 1, maxLength: 20 },
    }),
    object({ kind: { const: 'text' }, text: { type: 'string', maxLength: 4096 } }),
    object(
      {
        kind: { const: 'dialog' },
        dialogId: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
        accept: { type: 'boolean' },
        text: { type: 'string', maxLength: 4096 },
      },
      ['kind', 'dialogId', 'accept'],
    ),
  ],
};

const validate = new Ajv({
  coerceTypes: false,
  removeAdditional: false,
  strictNumbers: true,
}).compile({
  oneOf: [
    message('admit', { token: text }),
    message('visible', { visible: { type: 'boolean' } }),
    message('select', { targetId: text }),
    message('displayed', scope),
    message('take'),
    message('return', { lease: text }),
    message(
      'input',
      {
        ...scope,
        lease: text,
        scale: { type: 'number', exclusiveMinimum: 0, maximum: 100 },
        offsetX: { ...number, minimum: -100000, maximum: 100000 },
        offsetY: { ...number, minimum: -100000, maximum: 100000 },
        input,
      },
      ['lease'],
    ),
  ],
});

export function parseBrowserMessage(data: string): BrowserClientMessage {
  const message: BrowserClientMessage = JSON.parse(data);
  if (
    !validate(message) ||
    (message.type === 'input' && message.input.kind === 'key' && !isBrowserKey(message.input.key))
  )
    throw new Error('Invalid browser message');
  return message;
}
