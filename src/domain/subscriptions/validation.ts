import { ValidationError } from '../settings/index.ts';
import type { JsonValue, SubscriptionEvent, SubscriptionInput } from './types.ts';

export function jsonText(value: JsonValue, depth = 0): string {
  if (depth > 20) throw new Error('JSON exceeds maximum depth of 20');
  if (typeof value === 'object' && value !== null) return containerJson(value, depth);
  if (typeof value === 'number' && !Number.isFinite(value))
    throw new Error('Expected finite JSON values');
  if (value !== null && !['boolean', 'string', 'number'].includes(typeof value))
    throw new Error('Expected finite JSON values');

  return JSON.stringify(value);
}

function containerJson(
  value: Array<JsonValue> | { [key: string]: JsonValue },
  depth: number,
): string {
  if (Array.isArray(value)) {
    if (value.length > 65_536) throw new Error('JSON exceeds 64 KiB');

    return `[${Array.from(value, (item) => jsonText(item, depth + 1)).join(',')}]`;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype)
    throw new Error('Expected finite JSON values');

  const keys = Object.keys(value);

  if (keys.length > 65_536) throw new Error('JSON exceeds 64 KiB');

  return `{${keys
    .sort()
    .map((key) => `${JSON.stringify(key)}:${jsonText(value[key]!, depth + 1)}`)
    .join(',')}}`;
}

export function boundedJson(value: JsonValue): string {
  const text = jsonText(value);

  if (Buffer.byteLength(text) > 16_384) throw new Error('Config exceeds 16 KiB');

  return text;
}

export function validateFrame(message: JsonValue): void {
  if (Buffer.byteLength(JSON.stringify(message) + '\n') > 32_768)
    throw new Error('Subscription frame exceeds 32 KiB');
}

export function validateInput(input: SubscriptionInput): void {
  if (
    typeof input.scriptPath !== 'string' ||
    !input.scriptPath.trim() ||
    input.scriptPath.length > 4096
  )
    throw new ValidationError({
      scriptPath: ['must be a nonblank path of at most 4096 characters'],
    });
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean')
    throw new ValidationError({ enabled: ['must be a boolean'] });

  try {
    boundedJson(input.config);
  } catch (error) {
    throw new ValidationError({
      config: [error instanceof Error ? error.message : 'Invalid JSON'],
    });
  }
}

export function validateEvent(event: SubscriptionEvent): void {
  if (typeof event.id !== 'string' || !/^[A-Za-z0-9._:-]{1,200}$/.test(event.id))
    throw new Error('Event id must contain 1–200 ASCII letters, digits, or ._:-');
  const validText = typeof event.text === 'string' && event.text.trim();

  if (!validText || Buffer.byteLength(event.text) > 16_384)
    throw new Error('Event text must be nonblank and at most 16 KiB');
  validateCheckpoint(event.checkpoint);
  validateFrame({ type: 'event', event: { ...event } });
}

function validateCheckpoint(checkpoint: string | undefined): void {
  if (checkpoint === undefined) return;
  if (typeof checkpoint !== 'string' || Buffer.byteLength(checkpoint) > 4096)
    throw new Error('Checkpoint must be a string of at most 4 KiB');
}
