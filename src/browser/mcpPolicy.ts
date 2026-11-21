import { Ajv } from 'ajv';

import type { JsonObject, JsonValue } from '../domain/sessions/index.ts';

const ref = {
  type: 'string',
  pattern: '^(f[0-9]+)?e[0-9]+$',
  not: { pattern: '\\s' },
  maxLength: 64,
};

function tool(
  name: string,
  description: string,
  properties: JsonObject,
  required: Array<string> = [],
): JsonObject {
  return {
    name,
    description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
  };
}

// Only snapshot refs are accepted: MCP's general target parser also accepts locator expressions.
const tools = [
  tool(
    'browser_navigate',
    'Navigate to an HTTP(S) URL or about:blank.',
    {
      url: {
        type: 'string',
        maxLength: 8192,
        pattern: '^(https?://[^\\s]+|about:blank)$',
        not: { pattern: '\\s' },
      },
    },
    ['url'],
  ),
  tool('browser_snapshot', 'Read the current accessibility snapshot.', {}),
  tool('browser_take_screenshot', 'Capture the current viewport in memory. No file is saved.', {}),
  tool(
    'browser_click',
    'Click a snapshot ref. Selectors and expressions are forbidden.',
    { target: ref },
    ['target'],
  ),
  tool(
    'browser_type',
    'Fill an editable snapshot ref. Optionally submit with Enter.',
    {
      target: ref,
      text: { type: 'string', maxLength: 10000 },
      submit: { type: 'boolean' },
    },
    ['target', 'text'],
  ),
  tool(
    'browser_press_key',
    'Press and release one supported key. No held modifiers.',
    {
      key: {
        enum: [
          'Enter',
          'Tab',
          'Escape',
          'Backspace',
          'Delete',
          'ArrowLeft',
          'ArrowRight',
          'ArrowUp',
          'ArrowDown',
          'Home',
          'End',
          'PageUp',
          'PageDown',
          'Space',
        ],
      },
    },
    ['key'],
  ),
  tool(
    'browser_tabs',
    'List tabs, open and select a blank tab, or select or close a tab by index. Use browser_navigate after opening a new tab.',
    {
      action: { enum: ['list', 'new', 'select', 'close'] },
      index: { type: 'integer', minimum: 0, maximum: 255 },
    },
    ['action'],
  ),
];

const ajv = new Ajv({ coerceTypes: false, removeAdditional: false });
const validators = new Map(
  tools.map((entry) => [entry.name, ajv.compile(entry.inputSchema as JsonObject)]),
);

export function restrictedTools(): JsonValue {
  return structuredClone({ tools });
}

function validateNavigation(value: string): void {
  try {
    const url = new URL(value);
    if (!['http:', 'https:', 'about:'].includes(url.protocol) || url.username || url.password)
      throw new Error();
  } catch {
    throw new Error('Browser navigation denied');
  }
}

export function validateCall(name: string, args: JsonValue): JsonObject {
  const validate = validators.get(name);
  if (!validate) throw new Error('Browser tool denied');
  if (!validate(args)) throw new Error('Browser tool arguments denied');
  const input = args as JsonObject;

  if (name === 'browser_navigate') validateNavigation(input.url as string);
  if (
    name === 'browser_tabs' &&
    (input.action === 'select' || input.action === 'close') !== 'index' in input
  ) {
    throw new Error('Browser tab arguments denied');
  }
  // Copy before any await: the caller must not change an already validated request.
  return structuredClone(input);
}
