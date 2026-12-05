import { chmodSync, existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { onTestFinished } from 'vitest';

import type { Snapshot } from '../../src/shared/apiTypes.ts';
import { snapshot, submitPrompt } from '../support/bots/fixtures.ts';
import { listeningUrl, runCli } from '../support/cli.ts';
import { createTestBed } from '../support/testBed.ts';
import { createConversation, expect, test } from '../support/fixtures.ts';

test.for<Array<string>>([[], ['--help'], ['-h'], ['help']])(
  'CLI %j prints usage without starting the backend',
  async (args) => {
    const cli = runCli(args, process.env);
    onTestFinished(() => cli.stop());

    const result = await cli.exited;

    expect(result.code).toBe(0);
    expect(cli.stdout).toContain('Development usage: tsx src/cli/main.ts backend [--tailscale]');
    expect(cli.stdout).not.toContain('listening on');
    expect(cli.stderr).toBe('');
  },
);

test.for<Array<string>>([['invalid'], ['backend', '--invalid'], ['backend', 'extra']])(
  'CLI %j rejects invalid arguments',
  async (args) => {
    const cli = runCli(args, process.env);
    onTestFinished(() => cli.stop());

    const result = await cli.exited;

    expect(result.code).toBe(1);
    expect(cli.stderr).toContain('Invalid development command. Use --help.');
    expect(cli.stdout).toBe('');
  },
);

test('CLI shutdown closes the listener and terminates an active Pi worker', async ({ bed }) => {
  bed.pi.configure({ turns: [{ hold: true }] });
  const { session } = await createConversation(bed);
  await bed.request(`/api/ui/sessions/${session.id}/command`, {
    method: 'POST',
    json: { type: 'prompt', message: 'Keep working.' },
  });
  await expect
    .poll(
      async () => (await bed.json<Snapshot>(`/api/ui/sessions/${session.id}/snapshot`)).view.status,
    )
    .toBe('working');
  const workers = bed.pi.records().filter((record) => record.type === 'start');
  expect(workers).toHaveLength(1);
  expect(bed.cli.stdout).toContain(`Matato Pi listening on ${bed.url}`);

  await bed.cli.stop();

  expect((await bed.cli.exited).code).toBe(0);
  for (const worker of workers) expect(() => process.kill(worker.pid, 0)).toThrow();
  await expect(
    fetch(`${bed.url}/api/ui/agents`, { signal: AbortSignal.timeout(1000) }),
  ).rejects.toThrow();
  await bed.close();
  expect(existsSync(bed.root)).toBe(false);
});

test.skipIf(process.platform !== 'linux' || process.getuid?.() === 0)(
  'a Docker profile refuses live writers and opens the legacy conversation after a clean handoff',
  { timeout: 20_000 },
  async () => {
    const legacy = await createTestBed({}, { environment: { NODE_ENV: 'PROD' } });
    const children: Array<ReturnType<typeof runCli>> = [];
    onTestFinished(async () => {
      await Promise.all(children.map((child) => child.stop()));
      await legacy.close();
    });
    const { session } = await createConversation(legacy);
    await submitPrompt(legacy, session.id, 'Retain the itinerary after migration.');
    await expect
      .poll(async () => (await snapshot(legacy, session.id)).view.messages.length)
      .toBe(2);
    const history = (await snapshot(legacy, session.id)).view.messages;
    const home = legacy.environment.HOME!;
    const data = join(home, '.config', 'matato-pi');
    const pi = join(home, '.pi');
    const launch = () => {
      const cli = runCli(['backend'], {
        ...legacy.environment,
        MATATO_CONTAINER: '1',
        MATATO_DATA_DIR: data,
        MATATO_PI_DIR: pi,
      });
      children.push(cli);
      return cli;
    };

    // The old process owns the sibling lock directory. It must not be replaced or removed.
    const beforeHandoff = launch();
    expect((await beforeHandoff.exited).code).toBe(1);
    expect(beforeHandoff.stderr).toMatch(/profile marker/i);
    await legacy.cli.stop();
    writeFileSync(`${data}.lock`, 'matato-pi:docker-profile-v1\n', { flag: 'wx', mode: 0o600 });

    const server = launch();
    const url = await listeningUrl(server.child);
    // Old proper-lockfile owners must still fail after their stale-lock threshold expires.
    utimesSync(`${data}.lock`, 0, 0);
    const oldWriter = runCli(['backend'], legacy.environment);
    children.push(oldWriter);
    expect((await oldWriter.exited).code).toBe(1);
    const secondWriter = launch();
    expect((await secondWriter.exited).code).toBe(1);
    expect(secondWriter.stderr).toMatch(/another server owns the data directory/i);
    const readiness = await fetch(`${url}/api/ready`);
    expect(readiness.status).toBe(200);
    expect(readiness.headers.get('cache-control')).toBe('no-store');
    expect(await readiness.json()).toEqual({ product: 'matato-pi', protocol: 1, ready: true });
    const response = await fetch(`${url}/api/ui/sessions/${session.id}/snapshot`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      metadata: { id: session.id },
      view: { messages: history },
    });

    await server.stop();
    const replacement = launch();
    const nextUrl = await listeningUrl(replacement.child);
    const resumed = await fetch(`${nextUrl}/api/ui/sessions/${session.id}/snapshot`);
    expect(await resumed.json()).toMatchObject({ view: { messages: history } });
  },
);

test.skipIf(process.platform !== 'linux' || process.getuid?.() === 0)(
  'a headless server refuses nested profiles before it initializes either folder',
  async ({ bed }) => {
    const data = join(bed.root, 'selected-data');
    const pi = join(data, 'nested-pi');
    mkdirSync(pi, { recursive: true, mode: 0o700 });
    writeFileSync(`${data}.lock`, 'matato-pi:docker-profile-v1\n', { flag: 'wx', mode: 0o600 });

    const cli = runCli(['backend'], {
      ...bed.environment,
      MATATO_CONTAINER: '1',
      MATATO_DATA_DIR: data,
      MATATO_PI_DIR: pi,
    });
    onTestFinished(() => cli.stop());

    await expect(listeningUrl(cli.child)).rejects.toThrow(/separate.*directories/i);
    expect((await cli.exited).code).toBe(1);
    expect(existsSync(join(data, 'matato-pi.sqlite3'))).toBe(false);
    expect(existsSync(join(pi, 'agent'))).toBe(false);
  },
);

test.skipIf(process.platform !== 'linux' || process.getuid?.() === 0)(
  'a read-only transcript folder stops startup before database migration',
  async ({ bed }) => {
    const data = join(bed.root, 'selected-data');
    const pi = join(bed.root, 'selected-pi');
    const sessions = join(pi, 'agent', 'sessions');
    mkdirSync(data, { mode: 0o700 });
    mkdirSync(sessions, { recursive: true, mode: 0o700 });
    chmodSync(sessions, 0o500);
    writeFileSync(`${data}.lock`, 'matato-pi:docker-profile-v1\n', { flag: 'wx', mode: 0o600 });

    const cli = runCli(['backend'], {
      ...bed.environment,
      MATATO_CONTAINER: '1',
      MATATO_DATA_DIR: data,
      MATATO_PI_DIR: pi,
    });
    try {
      expect((await cli.exited).code).toBe(1);
      expect(cli.stderr).toMatch(/Pi sessions directory.*writable/);
      expect(cli.stderr).not.toContain(bed.root);
      expect(cli.stdout).not.toContain('listening on');
      expect(existsSync(join(data, 'matato-pi.sqlite3'))).toBe(false);
    } finally {
      await cli.stop();
      chmodSync(sessions, 0o700);
    }
  },
);

test('a forced CLI exit reports failure and removes an unowned test bed', async ({ bed }) => {
  expect(bed.pi.records()).toEqual([]);

  bed.cli.child.kill('SIGKILL');

  await expect(bed.close()).rejects.toThrow('CLI shutdown failed');
  expect(existsSync(bed.root)).toBe(false);
});
