/**
 * Splits plain text without markup injection or broken Unicode code points.
 * @param text - Message text to split.
 * @param size - Maximum code points per part, from 1 to 2000.
 * @returns Ordered text parts that fit Telegram's UTF-16 message limit.
 * @throws {Error} If the requested part size is invalid.
 */
export function renderTelegram(text: string, size = 2000): Array<string> {
  if (!Number.isInteger(size) || size < 1 || size > 2000) throw new Error('invalid_part_size');

  const points = [...text];
  const parts: Array<string> = [];

  for (let offset = 0; offset < points.length; offset += size)
    parts.push(points.slice(offset, offset + size).join(''));

  return parts;
}
