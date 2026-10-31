// Plain text prevents markup injection; 2000 codepoints fit Telegram's 4096 UTF-16 units.
export function renderTelegram(text: string, size = 2000): Array<string> {
  if (!Number.isInteger(size) || size < 1 || size > 2000) throw new Error('invalid_part_size');
  const points = [...text];
  const parts: Array<string> = [];
  for (let offset = 0; offset < points.length; offset += size)
    parts.push(points.slice(offset, offset + size).join(''));
  return parts;
}
