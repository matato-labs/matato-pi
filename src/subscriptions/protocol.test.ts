import { expect, it } from 'vitest';

import { eventValue, frame, maxFrame, readFrames } from './protocol.ts';

it('catches event validation exceptions and ignores data after a rejected frame', () => {
  const accepted: Array<string> = [];
  let rejected = 0;
  const read = readFrames(
    (message) => {
      eventValue(message);
      accepted.push('event');
    },
    () => rejected++,
  );
  read(Buffer.from('{"id":"x","text":false}\n'));
  read(Buffer.from('{"id":"x","text":"valid"}\n'));
  expect(rejected).toBe(1);
  expect(accepted).toEqual([]);
});

it('accepts fragmented and coalesced frames at the byte limit', () => {
  const messages: Array<string> = [];
  const read = readFrames(
    (value) => messages.push(String(value)),
    () => {
      throw new Error('Unexpected rejection');
    },
  );
  const full = frame('x'.repeat(maxFrame - 4));
  read(Buffer.from(full.slice(0, 100)));
  read(Buffer.from(full.slice(100) + frame('é')));
  read.end();
  expect(messages).toEqual(['x'.repeat(maxFrame - 4), 'é']);
});

it.each(['x'.repeat(maxFrame), '{"type":"ready"}'])(
  'rejects oversized or truncated input at EOF',
  (input) => {
    let rejected = 0;
    const read = readFrames(
      () => {},
      () => rejected++,
    );
    read(Buffer.from(input));
    read.end();
    read(Buffer.from('x'.repeat(maxFrame)));
    expect(rejected).toBe(1);
  },
);

it('counts JSON escaping and UTF-8 overhead when bounding frames', () => {
  expect(() => frame({ config: '\0'.repeat(6000) })).toThrow('Subscription worker failed');
  expect(() => frame('é'.repeat(maxFrame / 2))).toThrow('Subscription worker failed');
});
