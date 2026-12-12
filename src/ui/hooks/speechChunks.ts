import { maxPlaybackBytes } from '../../shared/speech.ts';

const openingCharacters = 240;
const encoder = new TextEncoder();

function chunkEnd(points: Array<string>, start: number) {
  const end = start === 0 ? Math.min(openingCharacters, points.length) : points.length;
  let limit = start;
  let bytes = 0;
  while (limit < end) {
    bytes += encoder.encode(points[limit]).byteLength;
    if (bytes > maxPlaybackBytes) break;
    limit++;
  }
  if (limit === points.length) return limit;

  const window = points.slice(start, limit);
  const endsSentence = (point: string, index: number) =>
    /[.!?。！？]/u.test(point) && /\s/u.test(points[start + index + 1] ?? '');
  const sentence =
    start === 0 ? window.findIndex(endsSentence) : window.findLastIndex(endsSentence);
  if (sentence >= 0) return start + sentence + 1;

  const word = window.findLastIndex((point) => /\s/u.test(point));
  return word < 0 ? limit : start + word + 1;
}

// Prefer complete sentences, then complete words. Split an oversized word only
// between Unicode code points.
export function* speechChunks(text: string) {
  const points = Array.from(text);
  let start = 0;
  while (start < points.length) {
    const end = chunkEnd(points, start);
    const chunk = points.slice(start, end).join('').trim();
    start = end;
    if (chunk) yield chunk;
  }
}
