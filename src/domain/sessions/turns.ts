import type { ImageInput, Turn, TurnInput, TurnPatch, TurnStatus } from './types.js';
export const admittedStatuses: Array<TurnStatus> = [
  'dispatching',
  'running',
  'waiting',
  'uncertain',
];
export const unfinishedStatuses: Array<TurnStatus> = ['queued', ...admittedStatuses];
export const waitingStatuses: Array<TurnStatus> = ['queued', 'dispatching', 'running', 'waiting'];
export function validateTurn(input: TurnInput, sourceKey: string, sourceKind: string): void {
  if (!sourceKey || !sourceKind) throw new Error('Empty turn source');
  if (new TextEncoder().encode(input.message).length > 100_000)
    throw new Error('Prompt exceeds 100 KB');
  if (Object.keys(input).some((key) => !['message', 'images'].includes(key)))
    throw new Error('Unsupported turn input');
  const images = input.images ?? [];
  if (!input.message.trim() && images.length === 0) throw new Error('Empty turn input');
  validateImages(images);
}
function validateImages(images: Array<ImageInput>): void {
  if (images.length > 4) throw new Error('Expected at most four images');
  if (images.reduce((sum, image) => sum + image.data.length, 0) > 14_000_000)
    throw new Error('Invalid images or encoded image payload exceeds 14 MB');
  for (const image of images) validateImage(image);
}
function validateImage(image: ImageInput): void {
  const supported = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(image.mimeType);
  const fields = Object.keys(image).every((key) => ['type', 'data', 'mimeType'].includes(key));
  const type = image.type === undefined || image.type === 'image';
  if (!supported || !fields || !type || !validBase64(image.data))
    throw new Error('Invalid images or encoded image payload exceeds 14 MB');
}
function validBase64(data: string): boolean {
  return data.length > 0 && data.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(data);
}
export function turnOutcome(turn: Turn): TurnPatch {
  if (!turn.result) return { status: 'failed', error: 'Turn ended without assistant output' };
  const reason = turn.result.stopReason ?? 'stop';
  if (['error', 'aborted', 'length', 'deferred'].includes(reason))
    return { status: 'failed', error: turn.result.errorMessage ?? reason };
  return { status: 'completed', error: null };
}
