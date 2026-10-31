import { resolve } from 'node:path';

import { expect, test, vi } from 'vitest';

import type { PiEvent } from '../src/domain/sessions/index.js';
import { JsonlFramer } from '../src/pi/framer.js';
import { PiProcess } from '../src/pi/process.js';

test('LF framing preserves split Unicode, literal separators and a final unterminated record exactly once', () => {
  const framer = new JsonlFramer();
  const first = '{"text":"é終😀\u2028line\u2029�"}';
  const last = '{"type":"agent_settled","text":"終😀"}';
  const bytes = Buffer.from(`${first}\r\n\n${last}\r`);
  const lines = [...bytes].flatMap((byte) => framer.push(Buffer.from([byte])));

  expect(lines).toEqual([first, '']);
  expect(framer.finish()).toEqual([last]);
  expect(framer.finish()).toEqual([]);
});

test.each([
  ['', []],
  ['record\r', ['record']],
  ['record\r\r', ['record\r']],
  [' \t\r', [' \t']],
  ['\r', ['']],
  ['\ufeffrecord', ['\ufeffrecord']],
  ['{"unfinished":', ['{"unfinished":']],
] as Array<[string, Array<string>]>)(
  'finish strips only one trailing CR from %j',
  (text, expected) => {
    const framer = new JsonlFramer();

    expect(framer.push(Buffer.from(text))).toEqual([]);
    expect(framer.finish()).toEqual(expected);
    expect(framer.finish()).toEqual([]);
  },
);

test.each([[0xff], [0xc3, 0x28], [0xc0, 0xaf], [0xed, 0xa0, 0x80], [0xf4, 0x90, 0x80, 0x80]])(
  'rejects corrupt UTF-8 bytes %j rather than substituting replacement characters',
  (...bytes) => {
    const framer = new JsonlFramer();

    expect(() => bytes.forEach((byte) => framer.push(Buffer.from([byte])))).toThrow(
      'invalid UTF-8',
    );
  },
);

test('rejects a truncated UTF-8 code point only when the stream ends', () => {
  const framer = new JsonlFramer();

  expect(framer.push(Buffer.from([0xf0, 0x9f]))).toEqual([]);
  expect(() => framer.finish()).toThrow('invalid UTF-8');
});

test('record bounds count wire bytes, including CR and buffered partial UTF-8, across chunks', () => {
  const framer = new JsonlFramer(4);

  expect(framer.push(Buffer.from('😀\né'))).toEqual(['😀']);
  expect(framer.push(Buffer.from('é'))).toEqual([]);
  expect(framer.finish()).toEqual(['éé']);
  expect(() => new JsonlFramer(4).push(Buffer.from('😀\r\n'))).toThrow('overlong');
  expect(() => new JsonlFramer(1).push(Buffer.from([0xe2, 0x82]))).toThrow('overlong');

  const partial = new JsonlFramer(1);

  partial.push(Buffer.from([0xe2]));

  expect(() => partial.push(Buffer.from([0x82]))).toThrow('overlong');

  const combined = new JsonlFramer(4);

  combined.push(Buffer.from('123'));

  expect(() => combined.push(Buffer.from('45\n'))).toThrow('overlong');
});

function fixture(mode: string, ending = '') {
  const lifecycle: Array<string> = [];
  const onEvent = vi.fn((event: PiEvent) => lifecycle.push(event.type));
  const onFailure = vi.fn(() => lifecycle.push('failure'));
  let finish = (_reason: string) => {};
  const exited = new Promise<string>((resolve) => {
    finish = resolve;
  });
  const onExit = vi.fn((reason: string) => {
    lifecycle.push('exit');
    finish(reason);
  });
  const child = new PiProcess({
    executable: process.execPath,
    args: [resolve('tests/piFinalRecord.mjs'), mode, ending],
    cwd: process.cwd(),
    environment: {},
    timeoutMs: 1000,
    shutdownGraceMs: 10,
    onEvent,
    onFailure,
    onExit,
  });

  return { child, exited, onEvent, onFailure, onExit, lifecycle };
}

test.each(['', '\r', '\n', '\r\n'])(
  'dispatches final RPC response with ending %j before rejecting remaining callers',
  async (ending) => {
    const value = fixture('response', ending);

    try {
      const response = value.child.request({ type: 'get_state' });
      const remaining = expect(value.child.request({ type: 'get_messages' })).rejects.toThrow(
        'Pi exited with status 0',
      );

      expect(await response).toEqual({
        type: 'response',
        id: 'rpc:1',
        success: true,
        data: { sessionId: 'fixture終😀\u2028\u2029' },
      });

      await remaining;

      expect(await value.exited).toBe('Pi exited with status 0');
      expect(value.onEvent).toHaveBeenCalledTimes(1);
      expect(value.onFailure).toHaveBeenCalledTimes(1);
      expect(value.onExit).toHaveBeenCalledTimes(1);
      await expect(value.child.request({ type: 'abort' })).rejects.toThrow(
        'Pi exited with status 0',
      );
    } finally {
      await value.child.stop();
    }
  },
);

test.each(['', '\n'])(
  'dispatches final event with ending %j once, before exit failure',
  async (ending) => {
    const value = fixture('event', ending);

    try {
      await expect(value.child.request({ type: 'get_state' })).rejects.toThrow(
        'Pi exited with status 0',
      );

      await value.exited;

      expect(value.onEvent.mock.calls.map(([event]) => event)).toEqual([
        { type: 'agent_start' },
        { type: 'agent_settled' },
      ]);
      expect(value.lifecycle).toEqual(['agent_start', 'agent_settled', 'failure', 'exit']);
    } finally {
      await value.child.stop();
    }
  },
);

test.each([
  ['incomplete', 'malformed JSON'],
  ['malformed', 'malformed JSON'],
  ['nonObject', 'non-object protocol record'],
  ['invalidResponse', 'invalid response'],
  ['invalidEvent', 'invalid protocol object'],
  ['invalidUtf8', 'invalid UTF-8'],
  ['truncatedUtf8', 'invalid UTF-8'],
])(
  'fails safely on %s at EOF through the normal protocol validation path',
  async (mode, message) => {
    const value = fixture(mode);

    try {
      await expect(value.child.request({ type: 'get_state' })).rejects.toThrow(message);
      expect(await value.exited).toContain(message);
      expect(value.onEvent.mock.calls.some(([event]) => event.type !== 'agent_start')).toBe(false);
      expect(value.onFailure).toHaveBeenCalledTimes(1);
      expect(value.onExit).toHaveBeenCalledTimes(1);
      await expect(value.child.request({ type: 'abort' })).rejects.toThrow(message);
    } finally {
      await value.child.stop();
    }
  },
);

test('does not dispatch the buffered final event after an earlier protocol failure', async () => {
  const value = fixture('priorFailure');

  try {
    await expect(value.child.request({ type: 'get_state' })).rejects.toThrow('non-object');

    await value.exited;

    expect(value.onEvent.mock.calls.map(([event]) => event)).toEqual([{ type: 'agent_start' }]);
  } finally {
    await value.child.stop();
  }
});

test('an unmatched final response cannot resolve another pending request', async () => {
  const value = fixture('unmatched');

  try {
    await expect(value.child.request({ type: 'get_state' })).rejects.toThrow(
      'Pi exited with status 0',
    );
    expect(await value.exited).toBe('Pi exited with status 0');
  } finally {
    await value.child.stop();
  }
});
