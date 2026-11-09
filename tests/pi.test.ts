import { expect, test } from 'vitest';

import { JsonlFramer, createPi, safeChildEnvironment, redactDiagnostics } from '../src/pi/index.ts';
import { parseRecord } from '../src/pi/protocol.ts';

import { resolve } from 'node:path';

test('framing supports byte-split UTF8, CRLF and literal Unicode separators, bounds unfinished records', () => {
  const framer = new JsonlFramer(100);
  const bytes = Buffer.from('{"text":"😀\u2028line\u2029"}\r\n');
  const lines = [...bytes].flatMap((byte) => framer.push(Buffer.from([byte])));

  expect(lines).toEqual(['{"text":"😀\u2028line\u2029"}']);
  expect(() => new JsonlFramer(2).push(Buffer.from('xxx'))).toThrow('overlong');
  expect(() => parseRecord('[]')).toThrow('non-object');
  expect(() => parseRecord('{')).toThrow('malformed');
});

test.each(['', ' ', '\t', '\r', ' \t\r'])(
  'whitespace-only protocol record %j is malformed, not ignored',
  (line) => {
    expect(() => parseRecord(line)).toThrow('malformed JSON');
  },
);

test('child env removes server/channel/previous bridge secrets but retains model credentials and parent unchanged', () => {
  const parent = {
    PATH: '/bin',
    API_TOKEN: 'server',
    SECRET_KEY_BASE: 'secret',
    TELEGRAM_BOT_TOKEN: 'telegram',
    MATATO_PI_AGENT_ID: '99',
    MATATO_PI_MEMORY_DIR: '/stale/memory',
    MATATO_PI_SECRETS_KEY: 'synthetic legacy migration key',
    MATATO_PI_MIGRATE_SECRETS: '1',
    ANTHROPIC_API_KEY: 'providerKey',
  };
  const env = safeChildEnvironment(parent, {
    API_TOKEN: 'scoped',
    MATATO_PI_SESSION_ID: 'session',
    WEB_APP_URL: 'http://127.0.0.1',
  });

  expect(env).toEqual({
    PATH: '/bin',
    ANTHROPIC_API_KEY: 'providerKey',
    API_TOKEN: 'scoped',
    MATATO_PI_SESSION_ID: 'session',
    WEB_APP_URL: 'http://127.0.0.1',
  });
  expect(parent.API_TOKEN).toBe('server');
  expect(redactDiagnostics('scoped providerKey Bearer hidden', env)).toBe(
    '[redacted] [redacted] Bearer [redacted]',
  );
});

test('model discovery is prompt-free and uses RPC no-session', async () => {
  const pi = createPi({
    executable: process.execPath,
    executableArgs: [resolve('tests/piFixture.mjs')],
    workingDirectory: process.cwd(),
    shutdownGraceMs: 10,
  });

  try {
    expect(await pi.discoverModels()).toEqual([{ id: 'test', provider: 'fixture' }]);
  } finally {
    await pi.close();
  }
});
