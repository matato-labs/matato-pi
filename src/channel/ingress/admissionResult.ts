import { ChannelError } from '../types.js';

import type { ChannelTurnResult } from '../types.js';

function nonempty(text: string): string {
  if (!text.length) throw new ChannelError('unsupported_result');

  return text;
}

/**
 * Extracts nonempty plain text from a supported channel turn result.
 * @param result - String or structured assistant output.
 * @returns Text content, joining text blocks with newlines.
 * @throws {ChannelError} If the result contains no supported nonempty text.
 */
export function channelResultText(result: ChannelTurnResult | undefined): string {
  if (typeof result === 'string') return nonempty(result);
  if (!result) throw new ChannelError('unsupported_result');
  if (result.text !== undefined) return nonempty(result.text);
  if (typeof result.content === 'string') return nonempty(result.content);

  const text =
    result.content
      ?.filter((block) => block.type === 'text')
      .map((block) => block.text ?? '')
      .join('\n') ?? '';

  return nonempty(text);
}
