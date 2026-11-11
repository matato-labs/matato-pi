import type { JsonValue, SubscriptionEvent } from '../domain/subscriptions/index.ts';

export const failure = 'Subscription worker failed';
export const maxFrame = 32_768;

export function frame(message: JsonValue): string {
  const text = JSON.stringify(message) + '\n';
  if (Buffer.byteLength(text) > maxFrame) throw new Error(failure);
  return text;
}

function textValue(value: JsonValue | undefined, limit: number): string {
  if (typeof value !== 'string' || Buffer.byteLength(value) > limit) throw new Error(failure);
  return value;
}

export function eventValue(value: JsonValue | undefined): SubscriptionEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(failure);
  const id = textValue(value.id, 256);
  const text = textValue(value.text, 16_384);
  if (!id.length) throw new Error(failure);
  const checkpoint =
    value.checkpoint === undefined ? {} : { checkpoint: textValue(value.checkpoint, 4096) };
  return { id, text, ...checkpoint };
}

export function readFrames(accept: (message: JsonValue) => void, reject: () => void) {
  let buffer = Buffer.alloc(0);
  let rejected = false;
  const fail = () => {
    rejected = true;
    buffer = Buffer.alloc(0);
    reject();
  };
  const read = (chunk: Buffer) => {
    if (rejected) return;
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length) {
      const newline = buffer.indexOf(10);
      if (newline < 0) {
        if (buffer.length >= maxFrame) fail();
        return;
      }
      if (newline + 1 > maxFrame) return fail();
      const text = buffer.subarray(0, newline).toString('utf8');
      buffer = buffer.subarray(newline + 1);
      try {
        accept(JSON.parse(text) as JsonValue);
      } catch {
        return fail();
      }
    }
  };
  return Object.assign(read, {
    end() {
      if (!rejected && buffer.length) fail();
    },
  });
}
