import { expect, test } from 'vitest';

import { resolve } from 'node:path';

import { PiDiagnostics } from '../src/pi/diagnostics.ts';
import { createPi } from '../src/pi/index.ts';
import { sessionFixture } from './sessionsFixture.ts';
import type { Snapshot } from '../src/domain/sessions/types.ts';

const credential = 'syntheticCredentialOnlyForThisFixture';
const environment = { FIXTURE_API_KEY: credential };

test('exact 8193-byte stderr cannot expose the credential minus its first character', () => {
  const diagnostics = new PiDiagnostics(environment);
  const bytes = Buffer.from(credential + '.'.repeat(8193 - credential.length));

  expect(bytes.length).toBe(8193);

  diagnostics.push(bytes);

  const result = diagnostics.finish();

  expect(result.includes(credential.slice(1))).toBe(false);
  expect(result).toBe('[overlong diagnostic line omitted]');
});

test('a line exactly at the budget retains useful context after full-value redaction', () => {
  const diagnostics = new PiDiagnostics(environment);

  diagnostics.push(Buffer.from(`${'x'.repeat(8192 - credential.length - 2)} ${credential}!`));

  const result = diagnostics.finish();

  expect(result.endsWith(' [redacted]!')).toBe(true);
  expect(result).not.toContain('omitted');
});

test('redacts before tail eviction even when many short lines cross the 8192-byte boundary', () => {
  const diagnostics = new PiDiagnostics(environment);
  const context = 'context\n'.repeat(1024).slice(0, 8193 - credential.length - 1);
  const bytes = Buffer.from(`${credential}\n${context}`);

  expect(bytes.length).toBe(8193);

  diagnostics.push(bytes);

  const result = diagnostics.finish();

  expect(result.includes(credential.slice(1))).toBe(false);
  expect(result.endsWith(context.trim())).toBe(true);
  expect(Buffer.byteLength(result)).toBeLessThanOrEqual(8192);
});

test('full-value and bearer redaction survive every byte split, including UTF-8 and EOF', () => {
  const bytes = Buffer.from(
    `é終😀 connection refused: ${credential}\nAuthorization: Bearer opaqueFixture\nRetry unavailable`,
  );

  for (let split = 0; split <= bytes.length; split++) {
    const diagnostics = new PiDiagnostics(environment);

    diagnostics.push(bytes.subarray(0, split));
    diagnostics.push(bytes.subarray(split));

    expect(diagnostics.finish()).toBe(
      'é終😀 connection refused: [redacted]\nAuthorization: Bearer [redacted]\nRetry unavailable',
    );
    expect(diagnostics.finish().includes(credential)).toBe(false);
  }
});

test('multiline and short environment credentials and bearer whitespace continuations stay masked', () => {
  const diagnostics = new PiDiagnostics({
    FIXTURE_TOKEN: 'firstFixturePart\r\nsecondFixturePart',
    FIXTURE_PASSWORD: 'xy',
    SHORT_API_KEY: credential.slice(0, 10),
    LONG_API_KEY: credential,
  });
  const bytes = Buffer.from(
    `firstFixturePart\r\nsecondFixturePart xy ${credential}\nBearer\n \t\nopaqueFixture context`,
  );

  for (const byte of bytes) diagnostics.push(Buffer.from([byte]));

  expect(diagnostics.finish()).toBe(
    '[redacted]\r\n[redacted] [redacted] [redacted]\nBearer\n \t\n[redacted] context',
  );
});

test('overlapping, regex-special and whitespace credentials are masked against original text', () => {
  const diagnostics = new PiDiagnostics({
    FIRST_TOKEN: 'abcdef',
    SECOND_TOKEN: 'defghi',
    SYMBOL_SECRET: '.*[]\\',
    SPACE_SECRET: 'two parts',
  });

  diagnostics.push(Buffer.from('abcdefghi .*[]\\\nBearer\ntwo parts context'));

  expect(diagnostics.finish()).toBe('[redacted] [redacted]\nBearer\n[redacted] context');
});

test.each([false, true])(
  'oversized credentials and repeated overflow remain bounded, newline=%s',
  (terminated) => {
    const secret = 'syntheticLongCredential'.repeat(10_000);
    const diagnostics = new PiDiagnostics({ FIXTURE_TOKEN: secret });

    diagnostics.push(Buffer.from('Prior connection refused\n'));

    for (let offset = 0; offset < secret.length; offset += 137)
      diagnostics.push(Buffer.from(secret.slice(offset, offset + 137)));

    if (terminated) diagnostics.push(Buffer.from('\nWorker connection refused\n'));

    const result = diagnostics.finish();

    expect(result.includes(secret.slice(-50))).toBe(false);
    expect(result).toContain('Prior connection refused');
    expect(result).toContain('[overlong diagnostic line omitted]');

    if (terminated) expect(result).toContain('connection refused');

    expect(Buffer.byteLength(result)).toBeLessThanOrEqual(8192);
  },
);

test('unknown bearer credentials cannot leak through line overflow or newline continuation', () => {
  const diagnostics = new PiDiagnostics({});

  diagnostics.push(Buffer.from(`Bearer${' '.repeat(8193)}\nopaqueFixture context\n`));

  expect(diagnostics.finish()).toBe('[overlong diagnostic line omitted]\n[redacted] context');
});

test.each(['boundary', 'split'])(
  'Pi exit diagnostics reach durable turn errors and session snapshots safely: %s',
  async (mode) => {
    const pi = createPi({
      executable: process.execPath,
      executableArgs: [resolve('tests/piDiagnosticsFixture.mjs')],
      workingDirectory: process.cwd(),
      environment,
      commandTimeoutMs: 1000,
      shutdownGraceMs: 10,
    });
    const snapshots: Array<Snapshot> = [];
    const fixture = sessionFixture({
      pi,
      onExit: (id) => {
        snapshots.push(fixture.sessions.snapshot(id));
      },
    });

    try {
      const session = await fixture.sessions.create();
      const turn = fixture.sessions.submitTurn(session.id, mode, 'test', { message: mode });
      const settled = await fixture.sessions.waitTurn(turn.id);

      expect(settled.status).toBe('uncertain');
      await expect.poll(() => snapshots.length).toBe(1);

      const snapshot = snapshots[0]!;

      expect(snapshot.view.error).toContain('Pi exited with status 1');
      expect(JSON.stringify(snapshot).includes(credential.slice(1))).toBe(false);
      expect(JSON.stringify(settled).includes(credential.slice(1))).toBe(false);
      expect(snapshot.view.error).toContain(
        mode === 'boundary'
          ? '[overlong diagnostic line omitted]'
          : 'Connection refused: [redacted]',
      );

      if (mode === 'split') expect(snapshot.view.error).toContain('Retry unavailable');
    } finally {
      await fixture.close();
    }
  },
);
