import { execFileSync } from 'node:child_process';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { configureTailscale } from '../src/cli/tailscale.js';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));

const status = (dnsName = 'bot.tail123.ts.net.', backendState = 'Running') =>
  JSON.stringify({ BackendState: backendState, Self: { DNSName: dnsName } });

beforeEach(() => {
  vi.mocked(execFileSync).mockReset();
  vi.mocked(execFileSync).mockReturnValue(status());
  vi.stubEnv('PORT', undefined);
  vi.stubEnv('MATATO_PI_EXTERNAL_ORIGIN', 'https://existing.example');
});

afterEach(() => vi.unstubAllEnvs());

describe('configureTailscale', () => {
  it('uses port 4000 by default and overrides the existing origin', () => {
    configureTailscale();

    expect(process.env.MATATO_PI_EXTERNAL_ORIGIN).toBe('https://bot.tail123.ts.net:4000');
    expect(execFileSync).toHaveBeenCalledWith('tailscale', ['status', '--json'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  });

  it.each([
    ['8443', 'https://bot.tail123.ts.net:8443'],
    ['443', 'https://bot.tail123.ts.net'],
    ['1', 'https://bot.tail123.ts.net:1'],
    ['65535', 'https://bot.tail123.ts.net:65535'],
  ])('uses PORT=%s', (port, origin) => {
    vi.stubEnv('PORT', port);

    configureTailscale();

    expect(process.env.MATATO_PI_EXTERNAL_ORIGIN).toBe(origin);
  });

  it('normalizes hostname case and accepts a hostname without a trailing dot', () => {
    vi.mocked(execFileSync).mockReturnValue(status('BOT.Tail123.ts.net'));

    configureTailscale();

    expect(process.env.MATATO_PI_EXTERNAL_ORIGIN).toBe('https://bot.tail123.ts.net:4000');
  });

  it.each([
    [
      'missing CLI',
      Object.assign(new Error('private details'), { code: 'ENOENT' }),
      /CLI not found/,
    ],
    [
      'timeout',
      Object.assign(new Error('private details'), { code: 'ETIMEDOUT' }),
      /Could not read/,
    ],
    ['command failure', new Error('private details'), /Could not read/],
  ])('reports %s without exposing command output', (_name, error, message) => {
    vi.mocked(execFileSync).mockImplementation(() => {
      throw error;
    });

    expect(configureTailscale).toThrow(message);
    expect(configureTailscale).not.toThrow(/private details/);
    expect(process.env.MATATO_PI_EXTERNAL_ORIGIN).toBe('https://existing.example');
  });

  it.each([
    ['malformed JSON', '{private details', /malformed JSON/],
    ['null status', 'null', /not running/],
    ['missing state', '{}', /not running/],
    ['inactive Tailscale', status('bot.tail123.ts.net', 'NeedsLogin'), /not running/],
    ['missing Self', '{"BackendState":"Running"}', /Self.DNSName/],
    ['missing DNSName', '{"BackendState":"Running","Self":{}}', /Self.DNSName/],
    ['null Self', '{"BackendState":"Running","Self":null}', /Self.DNSName/],
    ['non-string DNSName', '{"BackendState":"Running","Self":{"DNSName":42}}', /Self.DNSName/],
  ])('rejects %s without changing the origin', (_name, output, message) => {
    vi.mocked(execFileSync).mockReturnValue(output);

    expect(configureTailscale).toThrow(message);
    expect(process.env.MATATO_PI_EXTERNAL_ORIGIN).toBe('https://existing.example');
  });

  it.each([
    '',
    'ts.net',
    'bot.example.com',
    'bot.ts.net.evil.example',
    'https://bot.ts.net',
    'user@bot.ts.net',
    'bot.ts.net/path',
    'bot.ts.net:443',
    '-bot.ts.net',
    'bot-.ts.net',
    'bot_name.ts.net',
    'bot..ts.net',
    'bot.ts.net..',
    `${'a'.repeat(64)}.ts.net`,
    `${`${'a'.repeat(63)}.`.repeat(4)}ts.net`,
  ])('rejects invalid DNSName %j without changing the origin', (dnsName) => {
    vi.mocked(execFileSync).mockReturnValue(status(dnsName));

    expect(configureTailscale).toThrow(/Self.DNSName/);
    expect(process.env.MATATO_PI_EXTERNAL_ORIGIN).toBe('https://existing.example');
  });

  it.each(['', '0', '65536', '-1', '1.5', 'NaN', 'Infinity', '1e3', ' 443', '443 ', '443/path'])(
    'rejects invalid PORT=%j without changing the origin',
    (port) => {
      vi.stubEnv('PORT', port);

      expect(configureTailscale).toThrow(/PORT must be an integer from 1 to 65535/);
      expect(process.env.MATATO_PI_EXTERNAL_ORIGIN).toBe('https://existing.example');
    },
  );

  it('does not create an origin when configuration fails', () => {
    vi.stubEnv('MATATO_PI_EXTERNAL_ORIGIN', undefined);
    vi.stubEnv('PORT', 'invalid');

    expect(configureTailscale).toThrow(/PORT/);
    expect(process.env.MATATO_PI_EXTERNAL_ORIGIN).toBeUndefined();
  });
});
