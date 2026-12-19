import { Type, type TObject } from 'typebox';
import { Value } from 'typebox/value';

import { message, type McpTool } from './types.ts';

const resultSchema = Type.Object({
  isError: Type.Optional(Type.Literal(false)),
  content: Type.Array(
    Type.Union([
      Type.Object({ type: Type.Literal('text'), text: Type.String() }),
      Type.Object({
        type: Type.Literal('image'),
        data: Type.String(),
        mimeType: Type.Literal('image/jpeg'),
      }),
    ]),
  ),
});

export const browserTools: Array<McpTool> = [];

function register(action: string, label: string, description: string, parameters: TObject) {
  const name = `browser_${action}`;
  browserTools.push({
    name,
    label,
    description: `${description} Use the session browser. Never retry uncertain actions.`,
    parameters,
    async execute(args, ctx) {
      const response = await ctx.request('POST', 'internal/browser/tools', {
        name,
        arguments: args,
      });
      if (response.ok) {
        const result = await response.json();
        if (Value.Check(resultSchema, result)) return result;
      }
      return message('Browser unavailable. Delivery may be uncertain; no retry was made.', true);
    },
  });
}

const object = (fields: Parameters<typeof Type.Object>[0]) =>
  Type.Object(fields, { additionalProperties: false });
const target = Type.String({ description: 'Ref from the latest snapshot, not a selector.' });

register(
  'navigate',
  'Open page',
  'Navigate to an HTTP(S) URL or about:blank.',
  object({ url: Type.String() }),
);
register(
  'snapshot',
  'Read page',
  'Read the current accessibility snapshot before acting.',
  object({}),
);
register(
  'take_screenshot',
  'Capture browser',
  'Capture the current viewport. No file is saved.',
  object({}),
);
register('click', 'Click element', 'Click a snapshot ref.', object({ target }));
register(
  'type',
  'Fill field',
  'Fill an editable snapshot ref. Optionally submit with Enter.',
  object({ target, text: Type.String(), submit: Type.Optional(Type.Boolean()) }),
);
register(
  'press_key',
  'Press browser key',
  'Press and release one supported key.',
  object({
    key: Type.Enum([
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
    ]),
  }),
);
register(
  'tabs',
  'Browser tabs',
  'List shared tabs, open and select a blank tab, or select or close a tab by index. Use browser_navigate after opening a new tab.',
  object({
    action: Type.Enum(['list', 'new', 'select', 'close']),
    index: Type.Optional(Type.Integer({ minimum: 0, maximum: 255 })),
  }),
);
