import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, test } from 'vitest';

const roots: Array<string> = [];
const command = ['--import', 'tsx', 'src/cli/main.ts', 'backend', '--tailscale'];

function isolatedEnvironment() {
  const home = mkdtempSync(join(tmpdir(), 'matato-pi-tailscale-'));
  roots.push(home);
  return {
    home,
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      PI_CODING_AGENT_DIR: join(home, '.pi', 'agent'),
      MATATO_PI_SECRETS_KEY: '',
      MATATO_PI_EXTERNAL_ORIGIN: 'https://stale.example',
      NODE_ENV: 'PROD',
    },
  };
}

async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP address');
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return address.port;
}

function request(port: number, host: string, origin: string) {
  return new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
    const request = get(
      `http://127.0.0.1:${port}/api/ui/agents`,
      { headers: { Host: host, Origin: origin }, timeout: 3000 },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => (body += chunk));
        response.on('end', () => resolve({ status: response.statusCode, body }));
        response.on('error', reject);
      },
    );
    request.on('timeout', () => request.destroy(new Error('API request timed out')));
    request.on('error', reject);
  });
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('backend --tailscale reports a missing CLI rather than an invalid command', () => {
  const { home, env } = isolatedEnvironment();
  const result = spawnSync(process.execPath, command, {
    env: { ...env, PATH: home },
    encoding: 'utf8',
    timeout: 10_000,
  });

  expect(result.error).toBeUndefined();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Tailscale CLI not found. Install tailscale and sign in first.');
  expect(result.stderr).not.toContain('Invalid command');
  expect(existsSync(join(home, '.config', 'matato-pi'))).toBe(false);
});

test.skipIf(process.platform === 'win32' || !existsSync('dist/ui/index.html'))(
  'backend --tailscale starts with an isolated database and protects its derived external origin',
  async () => {
    const { home, env } = isolatedEnvironment();
    const port = await freePort();
    const host = `bot.tail123.ts.net:${port}`;
    const origin = `https://${host}`;
    writeFileSync(
      join(home, 'tailscale'),
      '#!/bin/sh\n[ "$*" = "status --json" ] || exit 2\nprintf \'%s\\n\' \'{"BackendState":"Running","Self":{"DNSName":"bot.tail123.ts.net."}}\'\n',
      { mode: 0o755 },
    );
    const child = spawn(process.execPath, command, {
      env: { ...env, PATH: `${home}:${process.env.PATH ?? ''}`, PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 25_000,
      killSignal: 'SIGKILL',
    });
    const closed = once(child, 'close');
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));

    try {
      await expect
        .poll(() => output, { timeout: 15_000 })
        .toContain(`Matato Pi listening on http://127.0.0.1:${port}`);
      expect(existsSync(join(home, '.config', 'matato-pi', 'matato-pi.sqlite3'))).toBe(true);
      expect(await request(port, host, origin)).toEqual({ status: 200, body: '{"agents":[]}' });
      expect(await request(port, host, 'https://evil.example')).toEqual({
        status: 403,
        body: '{"error":"Invalid Origin"}',
      });
      expect(await request(port, `bot.tail123.ts.net:${port + 1}`, origin)).toEqual({
        status: 403,
        body: '{"error":"Invalid Host"}',
      });
      expect((await request(port, 'stale.example', 'https://stale.example')).status).toBe(403);
      child.kill('SIGTERM');
      expect(await closed).toEqual([0, null]);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await closed;
    }
  },
  30_000,
);
